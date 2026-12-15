"""Native Hermes plugin for kelin-stack: 4 curated skills, 4 tools, 2 hooks, and /kelin."""
from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

PLUGIN_DIR = Path(__file__).resolve().parent

# Kept <=60 chars so Hermes's <available_skills> prompt never truncates them.
CORE_SKILLS: tuple[tuple[str, str], ...] = (
    ("kelin-mode", "工程总入口：按九条剧本自动路由、推进阶段门禁与按需读取配套技能。"),
    ("kelin-verify", "实跑验收：执行 verify.json 并绑定 git 工作树指纹，禁止口头完成。"),
    ("kelin-review", "交付自审：分级核查 P0/P1、扫描门禁完整性并绑定工作树指纹。"),
    ("kelin-ship", "纪律交付：提交前安检、文档对齐、合并车道判定与分支收尾。"),
)

REQUIRED_MODULES = (
    "kelin_runtime.py",
    "kelin_tools.py",
    "kelin_hooks.py",
    "kelin_slash.py",
)


def _load_sibling(mod_name: str, file_name: str) -> Any:
    if __package__:
        try:
            return __import__(f"{__package__}.{file_name[:-3]}", fromlist=[file_name[:-3]])
        except ImportError:
            mod = None
        if mod is not None:
            return mod
    spec = importlib.util.spec_from_file_location(mod_name, PLUGIN_DIR / file_name)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {file_name}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def register(ctx: Any) -> None:
    for rel in REQUIRED_MODULES:
        if not (PLUGIN_DIR / rel).is_file():
            raise FileNotFoundError(PLUGIN_DIR / rel)

    rt = _load_sibling("kelin_stack_runtime", "kelin_runtime.py")
    stack_root = rt.resolve_stack_root()

    for skill_name, desc in CORE_SKILLS:
        skill_md = stack_root / "skills" / skill_name / "SKILL.md"
        if not skill_md.is_file():
            raise FileNotFoundError(skill_md)
        ctx.register_skill(name=skill_name, path=skill_md, description=desc)

    tools_mod = _load_sibling("kelin_stack_tools", "kelin_tools.py")
    hooks_mod = _load_sibling("kelin_stack_hooks", "kelin_hooks.py")
    slash_mod = _load_sibling("kelin_stack_slash", "kelin_slash.py")

    tools_mod.register_tools(ctx)
    hooks_mod.register_hooks(ctx)
    slash_mod.register_command(ctx)
