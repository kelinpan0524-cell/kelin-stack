"""Zero-token `/kelin` slash command for instant kelin-stack status overview."""
from __future__ import annotations

import json
from pathlib import Path
import shlex
from typing import Any

try:
    from . import kelin_runtime as rt
except ImportError:
    import importlib.util as _ilu

    _spec = _ilu.spec_from_file_location("kelin_stack_runtime", Path(__file__).resolve().parent / "kelin_runtime.py")
    rt = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(rt)

CORE_SKILLS = ("kelin-mode", "kelin-verify", "kelin-review", "kelin-ship")


def _discover_kelin_workspaces() -> list[Path]:
    projects = Path.home() / "Projects"
    if not projects.is_dir():
        return []
    found: list[Path] = []
    for child in sorted(projects.iterdir()):
        if not child.is_dir() or child.is_symlink():
            continue
        state = child / ".kelin" / "state.json"
        if state.is_file() and not state.is_symlink():
            found.append(child.resolve())
        if len(found) >= 20:
            break
    return found


def _summarize_workspace(root: Path) -> str:
    state_path, err = rt.assert_safe_subpath(root, ".kelin", "state.json")
    mode_label = "未初始化"
    if not err and state_path is not None and state_path.is_file():
        try:
            state = json.loads(state_path.read_text(encoding="utf-8"))
            if isinstance(state, dict) and state.get("mode") and state.get("phase"):
                mode_label = f"{state['mode']}/{state['phase']}"
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            mode_label = "state.json 损坏"
    acc = rt.check_acceptance_freshness(root)
    acc_status = acc.get("status", "UNKNOWN")
    freeze_path, f_err = rt.assert_safe_subpath(root, ".kelin", "freeze.json")
    freeze_tag = " | 冻结中" if (not f_err and freeze_path is not None and freeze_path.is_file()) else ""
    return f"- {root.name} | 阶段: {mode_label} | 验收: {acc_status}{freeze_tag}"


def format_kelin_overview(raw_args: str = "") -> str:
    try:
        tokens = shlex.split(raw_args) if raw_args and raw_args.strip() else []
    except ValueError as exc:
        return f"参数解析失败: {exc}"

    safety = rt.read_safety_mode()
    if tokens == ["safety"]:
        return f"kelin-safety 当前模式：{safety}（通过 KELIN_SAFETY 或 ~/.kelin/safety.mode 控制：off / relaxed / strict）。"

    if tokens == ["skills"]:
        try:
            skills_dir = rt.resolve_stack_root() / "skills"
            total = sum(1 for p in skills_dir.iterdir() if p.is_dir() and (p / "SKILL.md").is_file())
        except OSError:
            total = 0
        return (
            f"kelin-stack 已内置 {total} 个技能。"
            f"开场常驻 4 个核心入口（{', '.join(CORE_SKILLS)}），其余技能通过 kelin_skill 按需加载。"
        )

    roots: list[Path] = []
    errors: list[str] = []
    if tokens:
        for tok in tokens:
            if tok.startswith("--"):
                continue
            resolved, err = rt.validate_dir(tok)
            if err or resolved is None:
                errors.append(f"- {tok}：{err}")
            else:
                roots.append(resolved)
    else:
        roots = _discover_kelin_workspaces()

    if not roots and not errors:
        return (
            f"当前 ~/Projects 下未发现活跃的 .kelin/state.json 工作区（安全钩子={safety}）。\n"
            "用法：/kelin [项目路径 ...] | /kelin safety | /kelin skills"
        )

    lines = [_summarize_workspace(r) for r in roots] + errors
    header = f"Kelin Stack 状态速览（安全钩子={safety}，共 {len(roots)} 个工作区）："
    return "\n".join([header, *lines[:20]])


def register_command(ctx: Any) -> None:
    if not hasattr(ctx, "register_command"):
        return
    ctx.register_command(
        "kelin",
        lambda raw_args="", session_key="", **_: format_kelin_overview(raw_args),
        description="只读查看 Kelin Stack 工作区阶段、验收指纹与安全钩子状态（零模型消耗）",
        args_hint="[项目路径 ...] | safety | skills",
    )
