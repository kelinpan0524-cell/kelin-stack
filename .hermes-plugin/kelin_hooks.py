"""Native Hermes hooks for kelin-stack: pre_tool_call (kelin-safety) and pre_verify."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
from typing import Any

try:
    from . import kelin_runtime as rt
except ImportError:
    import importlib.util as _ilu

    _spec = _ilu.spec_from_file_location("kelin_stack_runtime", Path(__file__).resolve().parent / "kelin_runtime.py")
    rt = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(rt)

GUARDED_TOOLS = frozenset({"terminal", "write_file", "patch"})
VERIFY_ACTIVE_MODES = frozenset({"light", "feature", "fix", "legacy"})
VERIFY_ACTIVE_PHASES = frozenset({"build", "verify", "refine"})
READONLY_MODES = frozenset({"audit", "investigate"})
PATCH_MOVE_RE = re.compile(r"^(\*\*\*\s*Move\s+File:\s*)(.+?)(\s*->\s*)(.+)$")
PATCH_TARGET_RE = re.compile(r"^(\*\*\*\s*(?:Update\s+File|Add\s+File|Delete\s+File|Move\s+to):\s*)(.+)$")


_CWD_SENTINELS = frozenset({"default", "auto", "none", "null", "cwd", "."})


def _valid_abs_cwd(raw: Any) -> Path | None:
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text or text.lower() in _CWD_SENTINELS:
        return None
    p = Path(text).expanduser()
    return Path(os.path.abspath(str(p))) if p.is_absolute() else None


def _resolve_task_cwd(task_id: str = "") -> Path:
    """Resolve active task/session cwd matching Hermes file_tools_paths precedence."""
    tid = (task_id or "").strip() or "default"
    try:
        from tools.terminal_tool import get_session_cwd, resolve_task_overrides

        hit = _valid_abs_cwd(get_session_cwd(tid))
        if hit is not None:
            return hit
        overrides = resolve_task_overrides(tid)
        if isinstance(overrides, dict):
            hit = _valid_abs_cwd(overrides.get("cwd"))
            if hit is not None:
                return hit
    except Exception:
        hit = None
    try:
        from agent.runtime_cwd import scope_terminal_cwd

        scoped = _valid_abs_cwd(scope_terminal_cwd())
        if scoped is not None:
            return scoped
    except Exception:
        scoped = None
    env_hit = _valid_abs_cwd(os.environ.get("TERMINAL_CWD"))
    if env_hit is not None:
        return env_hit
    return Path(os.path.abspath(str(Path.cwd())))


def _to_abs_lexical(raw: str, base_cwd: Path) -> Path:
    p = Path(raw.strip()).expanduser()
    if not p.is_absolute():
        p = base_cwd / p
    return Path(os.path.abspath(str(p)))


def _prepare_hook_checks(tool_name: str, args: dict[str, Any], task_id: str = "") -> list[tuple[dict[str, Any], str]]:
    """Build normalized (tool_input, hook_cwd) check pairs across every affected target root."""
    normalized = dict(args)
    base_cwd = _resolve_task_cwd(task_id)
    if tool_name == "terminal":
        raw_wd = args.get("workdir") or args.get("cwd")
        exec_dir = _to_abs_lexical(raw_wd, base_cwd) if isinstance(raw_wd, str) and raw_wd.strip() else base_cwd
        normalized["workdir"] = str(exec_dir)
        root = rt.find_freeze_or_project_root(exec_dir)
        return [(normalized, str(root or exec_dir))]

    targets: list[Path] = []
    raw_path = args.get("path")
    if isinstance(raw_path, str) and raw_path.strip():
        target = _to_abs_lexical(raw_path, base_cwd)
        normalized["path"] = str(target)
        targets.append(target)

    if isinstance(args.get("patch"), str) and args["patch"].strip():
        rewritten: list[str] = []
        for line in args["patch"].splitlines():
            move_match = PATCH_MOVE_RE.match(line)
            if move_match and move_match.group(2).strip() and move_match.group(4).strip():
                src_p = _to_abs_lexical(move_match.group(2), base_cwd)
                dst_p = _to_abs_lexical(move_match.group(4), base_cwd)
                targets.append(src_p)
                targets.append(dst_p)
                rewritten.append(f"{move_match.group(1)}{src_p}{move_match.group(3)}{dst_p}")
                continue
            match = PATCH_TARGET_RE.match(line)
            if match and match.group(2).strip():
                p = _to_abs_lexical(match.group(2), base_cwd)
                targets.append(p)
                rewritten.append(f"{match.group(1)}{p}")
            else:
                rewritten.append(line)
        normalized["patch"] = "\n".join(rewritten)

    if not targets:
        root = rt.find_freeze_or_project_root(base_cwd)
        return [(normalized, str(root or base_cwd))]

    cwds: list[str] = []
    seen: set[str] = set()
    for target in targets:
        root = rt.find_freeze_or_project_root(target)
        cwd_str = str(root or target.parent)
        if cwd_str not in seen:
            seen.add(cwd_str)
            cwds.append(cwd_str)
    return [(normalized, cwd_str) for cwd_str in cwds]


def on_pre_tool_call(tool_name: str = "", args: Any = None, task_id: str = "", **_: Any) -> dict[str, str] | None:
    """Check workflow writes even if optional shell safety is disabled."""
    mode = rt.read_safety_mode()
    workflow_gate = rt.read_workflow_gate()
    if tool_name not in GUARDED_TOOLS or (mode == "off" and tool_name == "terminal"):
        return None
    tool_args = args if isinstance(args, dict) else {}
    first_approve: dict[str, str] | None = None
    for normalized_args, hook_cwd in _prepare_hook_checks(tool_name, tool_args, task_id=task_id):
        payload = {
            "hook_event_name": "PreToolUse",
            "tool_name": tool_name,
            "tool_input": normalized_args,
            "cwd": hook_cwd,
        }
        res = rt.run_node_script(
            "hooks/pre-tool-use.mjs",
            ["--host", "hermes"],
            stdin_text=json.dumps(payload, ensure_ascii=False),
            timeout=10,
            extra_env={"KELIN_SAFETY": mode, "KELIN_WORKFLOW_GATE": workflow_gate},
        )
        data = res.get("data")
        if not res.get("ok") or not isinstance(data, dict) or data.get("decision") not in ("allow", "ask", "deny"):
            detail = res.get("error") or (res.get("stderr") or res.get("stdout") or "invalid hook output").strip()[:160]
            return {"action": "block", "message": f"[kelin-safety] 安全检查执行失败（已按 fail-closed 拦截）：{detail}"}

        decision = data["decision"]
        reason = str(data.get("reason") or "").strip()
        if decision == "deny":
            return {"action": "block", "message": f"[kelin-safety] {reason or '高危操作已被策略拦截'}"}
        if decision == "ask" and first_approve is None:
            first_approve = {"action": "approve", "message": f"[kelin-safety] {reason or '操作需要人工确认后继续'}"}
    return first_approve


def _is_runtime_kelin_path(repo: Path, target: Path) -> bool:
    try:
        rel = Path(os.path.abspath(str(target))).relative_to(Path(os.path.abspath(str(repo)))).as_posix()
    except ValueError:
        try:
            rel = target.resolve().relative_to(repo.resolve()).as_posix()
        except ValueError:
            return False
    return rel == ".kelin" or (rel.startswith(".kelin/") and not rel.startswith(".kelin/ci/"))


def _repo_requires_verify(repo: Path) -> bool:
    """Only enforce pre_verify in repos that actively opted into kelin-stack."""
    state_path, state_err = rt.assert_safe_subpath(repo, ".kelin", "state.json")
    verify_path, verify_err = rt.assert_safe_subpath(repo, ".kelin", "verify.json")
    has_verify_spec = not verify_err and verify_path is not None and verify_path.is_file()

    if not state_err and state_path is not None and state_path.is_file():
        try:
            state = json.loads(state_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return has_verify_spec
        if isinstance(state, dict):
            mode = str(state.get("mode") or "")
            phase = str(state.get("phase") or "")
            if phase == "done" or mode in READONLY_MODES:
                return False
            if mode in VERIFY_ACTIVE_MODES and phase in VERIFY_ACTIVE_PHASES:
                return True
    return has_verify_spec


def on_pre_verify(
    *,
    session_id: str = "",
    attempt: int = 0,
    changed_paths: list[str] | None = None,
    **_: Any,
) -> dict[str, str] | None:
    """Nudge once when code in a kelin-managed repo was edited without a fresh VERIFIED receipt."""
    if attempt >= 1 or not changed_paths:
        return None
    base_cwd = _resolve_task_cwd(session_id)
    repos: list[Path] = []
    seen: set[Path] = set()
    for raw in changed_paths:
        if not isinstance(raw, str) or not raw.strip():
            continue
        target = _to_abs_lexical(raw, base_cwd)
        repo = rt.find_git_root(target)
        if repo is None or _is_runtime_kelin_path(repo, target):
            continue
        real_repo = repo.resolve()
        if real_repo not in seen:
            seen.add(real_repo)
            repos.append(real_repo)

    unverified: list[str] = []
    for repo in repos:
        if not _repo_requires_verify(repo):
            continue
        check = rt.check_acceptance_freshness(repo)
        if not check.get("ok"):
            status = check.get("status", "UNVERIFIED")
            reason = check.get("reason", "尚未验收")
            unverified.append(f"{repo.name}（{status}：{reason}）")

    if not unverified:
        return None
    joined = "；".join(unverified)
    return {
        "action": "continue",
        "message": (
            f"[kelin-stack pre_verify] 本轮修改了已接入 kelin-stack 的仓库代码，但缺少与当前工作树匹配的 VERIFIED 验收回执：{joined}。"
            "请先调用 kelin_verify 运行真实验收并核对输出，确认通过后再向用户汇报完成（若确实无法运行请如实报告未验证项）。"
        ),
    }


def register_hooks(ctx: Any) -> None:
    if not hasattr(ctx, "register_hook"):
        return
    ctx.register_hook("pre_tool_call", on_pre_tool_call)
    ctx.register_hook("pre_verify", on_pre_verify)
