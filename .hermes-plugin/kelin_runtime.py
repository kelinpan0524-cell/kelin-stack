"""Shared runtime helpers for the kelin-stack Hermes native plugin (stdlib only)."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from typing import Any

PLUGIN_DIR = Path(__file__).resolve().parent
VALID_SAFETY_MODES = frozenset({"off", "relaxed", "strict"})
VALID_WORKFLOW_GATES = frozenset({"on", "off"})
_SEMVER_RE = re.compile(r"v?(\d+)(?:\.(\d+))?(?:\.(\d+))?")


def resolve_stack_root() -> Path:
    """Locate the directory containing bundled skills/ and hooks/."""
    for candidate in (PLUGIN_DIR, PLUGIN_DIR.parent):
        if (candidate / "skills").is_dir() and (candidate / "hooks").is_dir():
            return candidate
    raise FileNotFoundError(f"kelin-stack skills/ and hooks/ not found from {PLUGIN_DIR}")


def _nvm_sort_key(entry: Path) -> tuple[int, int, int, str]:
    match = _SEMVER_RE.fullmatch(entry.name)
    if match:
        return (int(match.group(1)), int(match.group(2) or 0), int(match.group(3) or 0), entry.name)
    return (-1, -1, -1, entry.name)


def find_node() -> str | None:
    """Resolve a working node executable across minimal gateway PATH environments."""
    override = (os.environ.get("KELIN_NODE_BIN") or "").strip()
    if override and os.path.isfile(override) and os.access(override, os.X_OK):
        return override
    on_path = shutil.which("node")
    if on_path:
        return on_path
    home = Path.home()
    candidates = [
        home / ".local" / "bin" / "node",
        Path("/opt/homebrew/bin/node"),
        Path("/usr/local/bin/node"),
        Path("/usr/bin/node"),
        home / ".volta" / "bin" / "node",
        home / ".fnm" / "current" / "bin" / "node",
        home / ".asdf" / "shims" / "node",
    ]
    nvm_dir = home / ".nvm" / "versions" / "node"
    if nvm_dir.is_dir():
        try:
            versions = sorted(nvm_dir.iterdir(), key=_nvm_sort_key, reverse=True)
        except OSError:
            versions = []
        for ver in versions:
            candidates.append(ver / "bin" / "node")
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def read_safety_mode() -> str:
    """Match hooks/pre-tool-use.mjs safety mode semantics (fail closed on invalid/unreadable values)."""
    env_val = (os.environ.get("KELIN_SAFETY") or "").strip().lower()
    if env_val:
        return env_val if env_val in VALID_SAFETY_MODES else "strict"
    mode_file = Path.home() / ".kelin" / "safety.mode"
    try:
        raw = mode_file.read_text(encoding="utf-8").strip().lower()
    except FileNotFoundError:
        return "off"
    except (OSError, UnicodeDecodeError):
        return "strict"
    if not raw:
        return "off"
    return raw if raw in VALID_SAFETY_MODES else "strict"


def read_workflow_gate() -> str:
    """Match hooks/pre-tool-use.mjs workflow gate semantics (default on; fail closed on invalid values)."""
    env_val = (os.environ.get("KELIN_WORKFLOW_GATE") or "").strip().lower()
    if not env_val:
        return "on"
    return env_val if env_val in VALID_WORKFLOW_GATES else "on"


def validate_dir(raw_path: str | None) -> tuple[Path | None, str | None]:
    if not isinstance(raw_path, str) or not raw_path.strip() or "\x00" in raw_path:
        return None, "root 必须是非空目录路径"
    target = Path(raw_path.strip()).expanduser()
    if not target.exists():
        return None, f"目录不存在: {target}"
    if not target.is_dir():
        return None, f"路径不是目录: {target}"
    return target.resolve(), None


def assert_safe_subpath(root: Path, *parts: str) -> tuple[Path | None, str | None]:
    """Ensure every segment under root is non-symlink and stays inside root."""
    real_root = root.resolve()
    cur = real_root
    for part in parts:
        if not part or part in (".", "..") or "/" in part or "\\" in part or "\x00" in part:
            return None, f"非法路径段: {part!r}"
        cur = cur / part
        if cur.is_symlink():
            return None, f"拒绝通过符号链接访问: {cur}"
    resolved = cur.resolve()
    if resolved != real_root and real_root not in resolved.parents:
        return None, f"路径越界: {cur}"
    return cur, None


def run_node_script(
    rel_script: str,
    argv: list[str],
    *,
    cwd: Path | None = None,
    stdin_text: str | None = None,
    timeout: int = 120,
    extra_env: dict[str, str] | None = None,
) -> dict[str, Any]:
    node_bin = find_node()
    if not node_bin:
        return {"ok": False, "exit_code": -1, "error": "node executable not found", "stdout": "", "stderr": "", "data": None}
    try:
        stack_root = resolve_stack_root()
    except FileNotFoundError as exc:
        return {"ok": False, "exit_code": -1, "error": str(exc), "stdout": "", "stderr": "", "data": None}
    script_path = (stack_root / rel_script).resolve()
    if stack_root.resolve() not in script_path.parents or not script_path.is_file():
        return {"ok": False, "exit_code": -1, "error": f"script not found: {rel_script}", "stdout": "", "stderr": "", "data": None}

    env = dict(os.environ)
    node_dir = str(Path(node_bin).resolve().parent)
    cur_path = env.get("PATH", "")
    path_parts = [p for p in cur_path.split(os.pathsep) if p]
    if node_dir not in path_parts:
        env["PATH"] = f"{node_dir}{os.pathsep}{cur_path}" if cur_path else node_dir
    env.setdefault("HERMES_PLUGIN_ROOT", str(stack_root))
    if extra_env:
        env.update(extra_env)

    proc = None
    try:
        proc = subprocess.Popen(
            [node_bin, str(script_path), *argv],
            cwd=str(cwd) if cwd else None,
            stdin=subprocess.PIPE if stdin_text is not None else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        stdout, stderr = proc.communicate(input=stdin_text, timeout=timeout)
    except subprocess.TimeoutExpired:
        if proc is not None:
            proc.terminate()
            try:
                proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.communicate()
        return {"ok": False, "exit_code": -1, "error": f"script timed out after {timeout}s: {rel_script}", "stdout": "", "stderr": "", "data": None}
    except OSError as exc:
        return {"ok": False, "exit_code": -1, "error": f"failed to run {rel_script}: {exc}", "stdout": "", "stderr": "", "data": None}

    parsed: Any = None
    stdout = stdout or ""
    if stdout.strip():
        try:
            parsed = json.loads(stdout)
        except json.JSONDecodeError:
            parsed = None
    return {
        "ok": proc.returncode == 0,
        "exit_code": proc.returncode,
        "stdout": stdout,
        "stderr": stderr or "",
        "data": parsed,
    }


def _lexical_start(path_obj: Path) -> Path:
    return Path(os.path.abspath(str(path_obj)))


def find_freeze_or_project_root(path_obj: Path) -> Path | None:
    """Find enclosing freeze root (preferred) or git root, walking lexically before dereferencing symlinks."""
    lex = _lexical_start(path_obj)
    for marker in ((".kelin", "freeze.json"), (".git",)):
        for candidate in (lex, *lex.parents):
            if os.path.lexists(candidate.joinpath(*marker)):
                return candidate
    try:
        resolved = path_obj.resolve() if os.path.lexists(path_obj) else path_obj.parent.resolve()
    except OSError:
        return None
    if resolved != lex:
        for marker in ((".kelin", "freeze.json"), (".git",)):
            for candidate in (resolved, *resolved.parents):
                if os.path.lexists(candidate.joinpath(*marker)):
                    return candidate
    return None


def find_git_root(path_obj: Path) -> Path | None:
    """Find enclosing git worktree root, walking lexically first so symlinks inside a repo still bind to it."""
    lex = _lexical_start(path_obj)
    for candidate in (lex, *lex.parents):
        if os.path.lexists(candidate / ".git"):
            return candidate
    try:
        resolved = path_obj.resolve() if os.path.lexists(path_obj) else path_obj.parent.resolve()
    except OSError:
        return None
    for candidate in (resolved, *resolved.parents):
        if os.path.lexists(candidate / ".git"):
            return candidate
    return None


def compute_fingerprint(root: Path) -> dict[str, Any]:
    res = run_node_script("skills/kelin-review/scripts/fingerprint.mjs", ["--root", str(root)], cwd=root, timeout=30)
    if not res["ok"] or not isinstance(res["data"], dict):
        return {"ok": False, "error": res.get("error") or (res.get("stderr") or "").strip() or "fingerprint failed"}
    return {"ok": True, **res["data"]}


def check_acceptance_freshness(root: Path) -> dict[str, Any]:
    """Compare .kelin/acceptance.json against verify.json specHash and live worktree fingerprint (read-only)."""
    acc_path, err = assert_safe_subpath(root, ".kelin", "acceptance.json")
    if err or acc_path is None:
        return {"ok": False, "status": "UNSAFE", "reason": err or "unsafe acceptance path"}
    if not acc_path.is_file():
        return {"ok": False, "status": "MISSING", "reason": "未找到 .kelin/acceptance.json"}
    try:
        receipt = json.loads(acc_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        return {"ok": False, "status": "INVALID", "reason": f"acceptance.json 无法解析: {exc}"}
    if not isinstance(receipt, dict):
        return {"ok": False, "status": "INVALID", "reason": "acceptance.json 格式无效"}
    verdict = str(receipt.get("verdict") or "UNKNOWN")
    if verdict != "VERIFIED" or receipt.get("ok") is not True:
        return {"ok": False, "status": verdict, "reason": f"最近一次验收结论为 {verdict}（非 VERIFIED）", "receipt": receipt}
    if receipt.get("worktreeMutated") is True:
        return {"ok": False, "status": "MUTATED", "reason": "验收执行期间工作树发生了变更", "receipt": receipt}

    spec_path: Path | None = None
    recorded_spec = receipt.get("specPath")
    if isinstance(recorded_spec, str) and recorded_spec.strip():
        rel_parts = tuple(p for p in Path(recorded_spec.strip()).parts if p not in ("", "."))
        if not rel_parts or Path(recorded_spec.strip()).is_absolute():
            return {"ok": False, "status": "UNSAFE", "reason": f"非法 specPath: {recorded_spec!r}"}
        spec_path, spec_err = assert_safe_subpath(root, *rel_parts)
        if spec_err:
            return {"ok": False, "status": "UNSAFE", "reason": spec_err}
        if spec_path is None or not spec_path.is_file():
            return {"ok": False, "status": "STALE", "reason": f"验收清单已缺失（{recorded_spec}），原回执失效"}
    else:
        for parts in ((".kelin", "verify.json"), ("verify.json",)):
            candidate, spec_err = assert_safe_subpath(root, *parts)
            if spec_err:
                return {"ok": False, "status": "UNSAFE", "reason": spec_err}
            if candidate is not None and candidate.is_file():
                spec_path = candidate
                break
        if spec_path is None:
            return {"ok": False, "status": "STALE", "reason": "未找到 verify.json 验收清单，无法核对 specHash"}

    try:
        spec_hash = hashlib.sha256(spec_path.read_bytes()).hexdigest()
    except OSError as exc:
        return {"ok": False, "status": "ERROR", "reason": f"无法读取验收清单: {exc}"}
    if not receipt.get("specHash") or receipt.get("specHash") != spec_hash:
        return {
            "ok": False,
            "status": "STALE",
            "reason": "verify.json 已变更，工作树验收回执已失效",
            "expectedSpecHash": receipt.get("specHash"),
            "currentSpecHash": spec_hash,
        }

    fp = compute_fingerprint(root)
    if not fp.get("ok"):
        return {"ok": False, "status": "ERROR", "reason": fp.get("error", "无法计算工作树指纹"), "receipt": receipt}
    if fp.get("isGit") and receipt.get("worktreeFingerprint") != fp.get("fingerprint"):
        return {
            "ok": False,
            "status": "STALE",
            "reason": "代码在最近一次验收后又被改动，工作树指纹已变化",
            "expectedFingerprint": receipt.get("worktreeFingerprint"),
            "currentFingerprint": fp.get("fingerprint"),
        }
    total = receipt.get("total")
    failed = receipt.get("failed")
    passed = (total - failed) if isinstance(total, int) and isinstance(failed, int) else None
    return {
        "ok": True,
        "status": "CURRENT",
        "verdict": verdict,
        "worktreeFingerprint": receipt.get("worktreeFingerprint"),
        "total": total,
        "passed": passed,
        "failed": failed,
    }
