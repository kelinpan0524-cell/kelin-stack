"""Deterministic Hermes native tools wrapping kelin-stack Node scripts."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import re
import tempfile
from typing import Any

try:
    from . import kelin_runtime as rt
except ImportError:
    import importlib.util as _ilu

    _spec = _ilu.spec_from_file_location("kelin_stack_runtime", Path(__file__).resolve().parent / "kelin_runtime.py")
    rt = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(rt)

TOOLSET = "kelin_stack"
TOOL_NAMES = ("kelin_mode", "kelin_verify", "kelin_gate", "kelin_skill")
SLUG_RE = re.compile(r"^kelin-[a-z0-9-]+$")
REF_RE = re.compile(r"^[A-Za-z0-9._/@^~-]+$")
MODES = ("light", "feature", "fix", "legacy", "audit", "investigate", "prototype", "resume", "babysit")


def _dump(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False)


def _format_node_result(res: dict[str, Any], action: str) -> str:
    if isinstance(res.get("data"), dict):
        out = dict(res["data"])
        out.setdefault("ok", res["ok"])
        out.setdefault("exit_code", res["exit_code"])
        return _dump(out)
    return _dump({
        "ok": res["ok"],
        "action": action,
        "exit_code": res["exit_code"],
        "error": res.get("error") or (res.get("stderr") or "").strip() or None,
        "stdout": (res.get("stdout") or "").strip()[:4000],
    })


def _handle_mode(args: dict[str, Any]) -> str:
    action = str(args.get("action") or "").strip()
    if action == "budget":
        return _format_node_result(rt.run_node_script("skills/kelin-mode/scripts/budget.mjs", [], timeout=30), action)
    if action not in ("route", "setup", "init", "status", "advance", "rewind"):
        return _dump({"ok": False, "error": f"不支持的 action: {action}"})

    root, err = rt.validate_dir(args.get("root"))
    if err or root is None:
        return _dump({"ok": False, "error": err})

    argv = [action, "--root", str(root)]
    if action == "setup":
        argv.extend(["--host", "hermes"])
        if args.get("apply") is True:
            argv.append("--apply")
        if args.get("with_verify_app") is True:
            argv.append("--with-verify-app")
        if args.get("with_precommit") is True:
            argv.append("--with-precommit")
        if args.get("with_review_policy") is True:
            argv.append("--with-review-policy")
    elif action == "route":
        task = str(args.get("task") or "").strip()
        if not task:
            return _dump({"ok": False, "error": "route 需要非空 task"})
        argv.extend(["--task", task])
    elif action == "init":
        mode = str(args.get("mode") or "").strip()
        task = str(args.get("task") or "").strip()
        if mode:
            if mode not in MODES:
                return _dump({"ok": False, "error": f"不支持的 mode: {mode}"})
            argv.extend(["--mode", mode])
        if task:
            argv.extend(["--task", task])
        if not mode and not task:
            return _dump({"ok": False, "error": "init 至少需要 mode 或 task 之一"})
        if args.get("cross_module") is True:
            argv.append("--cross-module")
    elif action == "rewind":
        reason = str(args.get("reason") or "").strip()
        if not reason:
            return _dump({"ok": False, "error": "rewind 需要非空 reason"})
        argv.extend(["--reason", reason])

    res = rt.run_node_script("skills/kelin-mode/scripts/mode.mjs", argv, cwd=root, timeout=60)
    return _format_node_result(res, action)


def _atomic_write_json(target: Path, text: str) -> str | None:
    tmp_name: str | None = None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".kelin-acc-", dir=str(target.parent))
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text if text.endswith("\n") else text + "\n")
        os.replace(tmp_name, target)
        return None
    except OSError as exc:
        if tmp_name:
            try:
                os.unlink(tmp_name)
            except OSError:
                return f"写入失败且清理临时文件失败: {exc}"
        return f"写入失败: {exc}"


def _compute_verify_timeout_s(spec_path: Path) -> int:
    """Derive outer timeout from spec checks so run-acceptance.mjs manages per-check timeouts cleanly."""
    try:
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        checks = spec.get("checks") if isinstance(spec, dict) else None
        if isinstance(checks, list) and checks:
            total_ms = 0
            for item in checks:
                if not isinstance(item, dict) or item.get("skipped") is True:
                    continue
                raw_ms = item.get("timeoutMs")
                ms = 300_000
                if isinstance(raw_ms, (int, float)) and not isinstance(raw_ms, bool) and math.isfinite(raw_ms) and float(raw_ms).is_integer() and 1 <= int(raw_ms) <= 2_147_483_647:
                    ms = int(raw_ms)
                elif isinstance(raw_ms, str) and raw_ms.strip():
                    val = float(raw_ms.strip())
                    if math.isfinite(val) and val.is_integer() and 1 <= int(val) <= 2_147_483_647:
                        ms = int(val)
                total_ms += ms
            if total_ms > 0:
                return min(max(int((total_ms + 30_000) / 1000), 60), 3600)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError, TypeError):
        return 360
    return 360


def _handle_verify(args: dict[str, Any]) -> str:
    action = str(args.get("action") or "run").strip()
    root, err = rt.validate_dir(args.get("root"))
    if err or root is None:
        return _dump({"ok": False, "error": err})
    if action == "check":
        return _dump(rt.check_acceptance_freshness(root))
    if action != "run":
        return _dump({"ok": False, "error": f"不支持的 action: {action}"})

    raw_spec = args.get("spec_path")
    if isinstance(raw_spec, str) and raw_spec.strip():
        candidate = Path(raw_spec.strip()).expanduser()
        spec = candidate if candidate.is_absolute() else (root / candidate)
        spec_resolved = spec.resolve()
        if spec_resolved != root and root not in spec_resolved.parents:
            return _dump({"ok": False, "error": f"verify spec 越出项目目录: {spec}"})
        if spec.is_symlink() or not spec.is_file():
            return _dump({"ok": False, "error": f"找不到有效 verify spec: {spec}"})
        spec_path = spec
    else:
        spec_path = None
        for parts in ((".kelin", "verify.json"), ("verify.json",)):
            p, safe_err = rt.assert_safe_subpath(root, *parts)
            if not safe_err and p is not None and p.is_file():
                spec_path = p
                break
        if spec_path is None:
            return _dump({"ok": False, "error": "未找到 .kelin/verify.json 或 verify.json，请先声明验收命令清单"})

    spec_rel = spec_path.resolve().relative_to(root.resolve()).as_posix()
    res = rt.run_node_script(
        "skills/kelin-verify/scripts/run-acceptance.mjs",
        [str(spec_path), "--root", str(root), "--json"],
        cwd=root,
        timeout=_compute_verify_timeout_s(spec_path),
    )
    data = res.get("data")
    if not isinstance(data, dict):
        return _format_node_result(res, "run")

    data["specPath"] = spec_rel
    write_receipt = args.get("write_receipt", True) is not False
    if write_receipt:
        acc_path, safe_err = rt.assert_safe_subpath(root, ".kelin", "acceptance.json")
        if safe_err or acc_path is None:
            data["receiptWriteError"] = safe_err or "unsafe acceptance path"
            data["ok"] = False
            return _dump(data)
        write_err = _atomic_write_json(acc_path, json.dumps(data, ensure_ascii=False, indent=2))
        if write_err:
            data["receiptWriteError"] = write_err
            data["ok"] = False
        else:
            data["receiptPath"] = str(acc_path)
    return _dump(data)


def _handle_gate(args: dict[str, Any]) -> str:
    action = str(args.get("action") or "").strip()
    root, err = rt.validate_dir(args.get("root"))
    if err or root is None:
        return _dump({"ok": False, "error": err})

    base = str(args.get("base") or "").strip()
    if base and (base.startswith("-") or not REF_RE.fullmatch(base)):
        return _dump({"ok": False, "error": f"非法 git ref: {base}"})

    if action == "gate_scan":
        argv = ["--root", str(root)]
        if base:
            argv.extend(["--base", base])
        res = rt.run_node_script("skills/kelin-review/scripts/gate-scan.mjs", argv, cwd=root, timeout=60)
    elif action == "review_check":
        argv = ["--root", str(root)]
        raw_review = str(args.get("review_file") or "").strip()
        if raw_review:
            rev_path = Path(raw_review).expanduser()
            rev_abs = rev_path if rev_path.is_absolute() else (root / rev_path)
            if rev_abs.is_symlink():
                return _dump({"ok": False, "error": f"拒绝通过符号链接访问 review_file: {raw_review}"})
            rev_resolved = rev_abs.resolve()
            if rev_resolved != root and root not in rev_resolved.parents:
                return _dump({"ok": False, "error": f"review_file 越出项目目录: {raw_review}"})
            argv.extend(["--review", str(rev_abs)])
        if args.get("render") is True:
            _, kelin_err = rt.assert_safe_subpath(root, ".kelin")
            if kelin_err:
                return _dump({"ok": False, "error": kelin_err})
            argv.append("--render")
        if args.get("write_stamp") is True:
            _, stamp_err = rt.assert_safe_subpath(root, ".kelin", "review.json")
            if stamp_err:
                return _dump({"ok": False, "error": stamp_err})
            argv.append("--write")
        res = rt.run_node_script("skills/kelin-review/scripts/review-check.mjs", argv, cwd=root, timeout=60)
    elif action == "preflight":
        res = rt.run_node_script("skills/kelin-ship/scripts/preflight.mjs", [], cwd=root, timeout=60)
    elif action == "neat_check":
        res = rt.run_node_script("skills/kelin-neat/scripts/neat-check.mjs", ["--root", str(root)], cwd=root, timeout=60)
    elif action == "health":
        stack_only = _dump({
            "ok": False,
            "action": "health",
            "status": "STACK_ONLY",
            "error": "health self-check only runs on kelin-stack source checkout itself; run node dev/health.mjs inside kelin-stack",
        })
        try:
            stack_root = rt.resolve_stack_root().resolve()
        except FileNotFoundError:
            return stack_only
        health_script, safe_err = rt.assert_safe_subpath(stack_root, "dev", "health.mjs")
        if safe_err or health_script is None or health_script.is_symlink() or not health_script.is_file():
            return stack_only
        if root.resolve() != stack_root:
            return stack_only
        res = rt.run_node_script("dev/health.mjs", ["--root", str(stack_root)], cwd=stack_root, timeout=180)
    else:
        return _dump({"ok": False, "error": f"不支持的 gate action: {action}"})
    return _format_node_result(res, action)


def _extract_frontmatter_desc(text: str) -> str:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return ""
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if line.startswith("description:"):
            return line.split(":", 1)[1].strip().strip("\"'")
    return ""


def _handle_skill(args: dict[str, Any]) -> str:
    try:
        skills_root = rt.resolve_stack_root() / "skills"
    except FileNotFoundError as exc:
        return _dump({"ok": False, "error": str(exc)})

    name = str(args.get("name") or "").strip()
    action = str(args.get("action") or ("view" if name else "list")).strip()

    if action == "list":
        entries = []
        for child in sorted(skills_root.iterdir()):
            if not child.is_dir() or child.is_symlink() or not SLUG_RE.fullmatch(child.name):
                continue
            skill_md = child / "SKILL.md"
            if not skill_md.is_file() or skill_md.is_symlink():
                continue
            desc = _extract_frontmatter_desc(skill_md.read_text(encoding="utf-8"))
            entries.append({"name": child.name, "description": desc[:100]})
        return _dump({"ok": True, "count": len(entries), "skills": entries})

    if action != "view":
        return _dump({"ok": False, "error": f"不支持的 action: {action}"})
    if not SLUG_RE.fullmatch(name):
        return _dump({"ok": False, "error": f"非法 skill 名称: {name!r}"})

    skill_dir, err = rt.assert_safe_subpath(skills_root, name)
    if err or skill_dir is None or not skill_dir.is_dir():
        return _dump({"ok": False, "error": err or f"未找到技能: {name}"})

    ref_name = str(args.get("reference") or "").strip()
    if ref_name:
        target, ref_err = rt.assert_safe_subpath(skill_dir, "references", ref_name)
        if ref_err or target is None or not target.is_file():
            return _dump({"ok": False, "error": ref_err or f"未找到参考手册: {ref_name}"})
    else:
        target, md_err = rt.assert_safe_subpath(skill_dir, "SKILL.md")
        if md_err or target is None or not target.is_file():
            return _dump({"ok": False, "error": md_err or f"未找到 {name}/SKILL.md"})

    refs_dir = skill_dir / "references"
    scripts_dir = skill_dir / "scripts"
    refs = sorted(p.name for p in refs_dir.iterdir() if p.is_file() and not p.is_symlink()) if refs_dir.is_dir() else []
    scripts = sorted(p.name for p in scripts_dir.iterdir() if p.is_file() and not p.is_symlink()) if scripts_dir.is_dir() else []
    return _dump({
        "ok": True,
        "name": name,
        "skill_dir": str(skill_dir.resolve()),
        "path": str(target.resolve()),
        "references": refs,
        "scripts": scripts,
        "content": target.read_text(encoding="utf-8"),
    })


TOOL_SPECS: dict[str, tuple[str, dict[str, Any], list[str], str]] = {
    "kelin_mode": (
        "Run kelin-mode workflow router, setup preview/apply, phase state machine (init/status/advance/rewind), or 24GB memory budget check.",
        {
            "action": {"type": "string", "enum": ["route", "setup", "init", "status", "advance", "rewind", "budget"]},
            "root": {"type": "string", "description": "Target project directory path (required except for budget)."},
            "task": {"type": "string", "description": "Task description for route or init."},
            "mode": {"type": "string", "enum": list(MODES), "description": "Explicit playbook mode for init."},
            "cross_module": {"type": "boolean", "description": "Mark task as cross-module during init."},
            "reason": {"type": "string", "description": "Reason for rewind."},
            "apply": {"type": "boolean", "description": "Write setup changes (default false = read-only preview)."},
            "with_verify_app": {"type": "boolean"},
            "with_precommit": {"type": "boolean"},
            "with_review_policy": {"type": "boolean"},
        },
        ["action"],
        "🧭",
    ),
    "kelin_verify": (
        "Run real acceptance checks from verify.json and atomically write .kelin/acceptance.json bound to the git worktree fingerprint, or check freshness.",
        {
            "root": {"type": "string", "description": "Target project directory path."},
            "action": {"type": "string", "enum": ["run", "check"], "description": "run (default) executes verify.json; check compares existing acceptance.json with live fingerprint."},
            "spec_path": {"type": "string", "description": "Optional verify.json path inside root (defaults to .kelin/verify.json or verify.json)."},
            "write_receipt": {"type": "boolean", "description": "Atomically save receipt to .kelin/acceptance.json (default true)."},
        },
        ["root"],
        "✅",
    ),
    "kelin_gate": (
        "Run deterministic kelin-stack delivery and review checks: gate_scan, review_check, preflight, neat_check, or health.",
        {
            "action": {"type": "string", "enum": ["gate_scan", "review_check", "preflight", "neat_check", "health"]},
            "root": {"type": "string", "description": "Target project directory path."},
            "base": {"type": "string", "description": "Optional git base ref for gate_scan."},
            "review_file": {"type": "string", "description": "Path to review gate JSON or legacy markdown for review_check (default .kelin/review-gate.json, fallback .kelin/review.md)."},
            "render": {"type": "boolean", "description": "Render companion markdown report from JSON review gate during review_check (default false)."},
            "write_stamp": {"type": "boolean", "description": "Write review fingerprint stamp during review_check (default false)."},
        },
        ["action", "root"],
        "🛡️",
    ),
    "kelin_skill": (
        "List or load any of the 31 bundled kelin-* workflow skills and their reference manuals on demand with resolved absolute skill_dir paths.",
        {
            "action": {"type": "string", "enum": ["list", "view"], "description": "list returns all 31 skills; view loads SKILL.md or a reference file."},
            "name": {"type": "string", "description": "Skill slug (e.g. kelin-plan, kelin-correctness, kelin-delegate)."},
            "reference": {"type": "string", "description": "Optional filename inside the skill's references/ directory."},
        },
        [],
        "📚",
    ),
}


def register_tools(ctx: Any) -> None:
    if not hasattr(ctx, "register_tool"):
        return
    handlers = {
        "kelin_mode": lambda args, **_: _handle_mode(args),
        "kelin_verify": lambda args, **_: _handle_verify(args),
        "kelin_gate": lambda args, **_: _handle_gate(args),
        "kelin_skill": lambda args, **_: _handle_skill(args),
    }
    for name in TOOL_NAMES:
        desc, props, required, emoji = TOOL_SPECS[name]
        params: dict[str, Any] = {"type": "object", "properties": props}
        if required:
            params["required"] = required
        ctx.register_tool(
            name=name,
            toolset=TOOLSET,
            schema={"name": name, "description": desc, "parameters": params},
            handler=handlers[name],
            description=desc,
            emoji=emoji,
        )
