#!/usr/bin/env bash
# kelin-stack 跨宿主安装器：把插件或 skills/ 装进 Codex / Antigravity / WorkBuddy / Hermes 认的目录。
# 安全底线：幂等；写入前显示全部目标；不覆盖非 kelin 内容；--uninstall 只删自己装的。
set -euo pipefail

REPO="$(cd "$(dirname "$0")" && pwd)"
SRC="$REPO/skills"
MANIFEST_NAME=".kelin-install.json"
PLUGIN_NAME="kelin-stack"
USAGE="用法: ./install.sh --host codex|antigravity|workbuddy|hermes|t3code|zcode [--scope project|user] [--path DIR] [--subset 'kelin-mode,kelin-plan,...'] [--symlink] [--uninstall] [--clean-legacy] [--dry-run]"

HOST="" SCOPE="project" TARGET="" SUBSET="" LINK=0 UNINSTALL=0 CLEAN_LEGACY=0 DRY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    --scope) SCOPE="$2"; shift 2 ;;
    --path) TARGET="$2"; shift 2 ;;
    --subset) SUBSET="$2"; shift 2 ;;
    --symlink) LINK=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --clean-legacy) CLEAN_LEGACY=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) echo "$USAGE"; exit 0 ;;
    *) echo "未知参数: $1"; echo "$USAGE"; exit 2 ;;
  esac
done

[[ -n "$HOST" ]] || { echo "缺少 --host"; echo "$USAGE"; exit 2; }

if [[ "$HOST" == "zcode" ]]; then
  echo "ZCode 不用本脚本安装，走插件市场："
  echo "  zcode plugins marketplace add kelinpan0524-cell/kelin-stack"
  echo "  zcode plugins install kelin-stack@kelin-stack-market"
  exit 0
fi

# 退出码：0=已卸载，3=未找到清单（无操作），非0且非3=失败
uninstall_skills_dir() {
  local dir="$1"
  if [[ ! -e "$dir/$MANIFEST_NAME" && ! -L "$dir/$MANIFEST_NAME" ]]; then
    return 3
  fi
  if [[ -L "$dir/$MANIFEST_NAME" || ! -f "$dir/$MANIFEST_NAME" ]]; then
    echo "拒绝卸载：${dir}/${MANIFEST_NAME} 不是常规清单文件。" >&2
    return 1
  fi
  echo "将删除以下条目（只删清单记录的 kelin-* 条目，位置: ${dir}）:"
  python3 - "$dir/$MANIFEST_NAME" <<'PY' || return 1
import json, pathlib, sys
mf = pathlib.Path(sys.argv[1])
data = json.loads(mf.read_text(encoding="utf-8"))
if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
    sys.exit(f"invalid manifest schema: {mf}")
for e in data["entries"]:
    print("  -", e)
PY
  if [[ $DRY -eq 1 ]]; then
    echo "(dry-run，未删除)"
    return 0
  fi
  python3 - "$dir/$MANIFEST_NAME" <<'PY' || return 1
import json, os, pathlib, re, shutil, sys
mf = pathlib.Path(sys.argv[1])
base = mf.parent.resolve()
m = json.loads(mf.read_text(encoding="utf-8"))
if not isinstance(m, dict) or not isinstance(m.get("entries"), list):
    sys.exit(f"invalid manifest schema: {mf}")
for e in m["entries"]:
    if not isinstance(e, str) or not re.fullmatch(r"kelin-[a-z0-9-]+", e):
        print("skip suspicious entry:", e)
        continue
    p = base / e
    if p.is_symlink():
        p.unlink()
        print("removed symlink", e)
        continue
    if p.exists():
        resolved = p.resolve()
        if resolved.parent != base:
            print("skip outside entry:", e)
            continue
        shutil.rmtree(resolved) if resolved.is_dir() else os.remove(resolved)
        print("removed", e)
mf.unlink()
PY
  return 0
}

guard_skills_dir() {
  local label="$1"
  local scope_root="$2"
  local dir="$3"
  python3 - "$label" "$scope_root" "$dir" "$MANIFEST_NAME" <<'PY' || return 1
import os, pathlib, sys
label, scope_arg, dir_arg, mf_name = sys.argv[1:5]
def assert_no_newline(val, kind):
    if "\n" in val or "\r" in val:
        sys.stderr.write(f"拒绝操作 {label} 含换行符的{kind}: {val!r}\n")
        sys.exit(1)
assert_no_newline(scope_arg, "安装根路径")
assert_no_newline(dir_arg, "技能目标路径")
raw_scope_str = scope_arg if os.path.isabs(scope_arg) else os.path.join(os.getcwd(), scope_arg)
raw_dest_str = dir_arg if os.path.isabs(dir_arg) else os.path.join(os.getcwd(), dir_arg)
lex_scope = pathlib.Path(os.path.abspath(scope_arg))
lex_dest = pathlib.Path(os.path.abspath(dir_arg))
raw_scope_real = pathlib.Path(os.path.realpath(raw_scope_str))
lex_scope_real = pathlib.Path(os.path.realpath(str(lex_scope)))
if raw_scope_real != lex_scope_real:
    sys.stderr.write(f"拒绝操作 {label} 含跨软链 '..' 的模糊路径: {scope_arg}（真实解析与词法折叠不一致）\n")
    sys.exit(1)
raw_dest_real = pathlib.Path(os.path.realpath(raw_dest_str))
lex_dest_real = pathlib.Path(os.path.realpath(str(lex_dest)))
if raw_dest_real != lex_dest_real:
    sys.stderr.write(f"拒绝操作 {label} 含跨软链 '..' 的目标路径: {dir_arg}（真实解析与词法折叠不一致）\n")
    sys.exit(1)
if lex_scope.is_symlink():
    sys.stderr.write(f"拒绝操作 {label} 符号链接安装根: {lex_scope}（保护外部共享目录不被误写或误删）\n")
    sys.exit(1)
try:
    rel = lex_dest.relative_to(lex_scope)
except ValueError:
    sys.stderr.write(f"拒绝操作 {label} 越界技能目录: {lex_dest}\n")
    sys.exit(1)
cursor = raw_scope_real
for part in rel.parts:
    cursor = cursor / part
    if cursor.is_symlink():
        sys.stderr.write(f"拒绝操作 {label} 符号链接技能目录或其父目录: {cursor}（保护外部共享目录不被误写或误删）\n")
        sys.exit(1)
    if os.path.lexists(cursor):
        if not cursor.is_dir():
            sys.stderr.write(f"拒绝操作 {label} 非目录路径: {cursor}\n")
            sys.exit(1)
        resolved = cursor.resolve()
        if resolved != raw_scope_real and raw_scope_real not in resolved.parents:
            sys.stderr.write(f"拒绝操作 {label} 越界技能目录: {cursor}\n")
            sys.exit(1)
mf = cursor / mf_name
if mf.is_symlink():
    sys.stderr.write(f"拒绝操作符号链接安装清单: {mf}\n")
    sys.exit(1)
if os.path.lexists(mf) and not mf.is_file():
    sys.stderr.write(f"拒绝操作非文件安装清单: {mf}\n")
    sys.exit(1)
scope_out = str(raw_scope_real)
dest_out = str(cursor)
assert_no_newline(scope_out, "规范安装根路径")
assert_no_newline(dest_out, "规范技能目标路径")
print(scope_out)
print(dest_out)
PY
}

read_guard_pair() {
  local raw="$1"
  local line1="" line2="" extra=""
  if ! { IFS= read -r line1 && IFS= read -r line2 && ! IFS= read -r extra; } <<< "$raw"; then
    echo "内部校验异常：路径规范化输出不是恰好两行。" >&2
    return 1
  fi
  if [[ -z "$line1" || -z "$line2" || "$line1" != /* || "$line2" != /* ]]; then
    echo "内部校验异常：规范化路径非合法绝对路径。" >&2
    return 1
  fi
  GUARD_SCOPE="$line1"
  GUARD_DEST="$line2"
  return 0
}

validate_source_skills() {
  local src_dir="$1"
  shift
  python3 - "$src_dir" "$@" <<'PY' || return $?
import os, pathlib, re, sys
def raise_walk_error(err):
    raise err
src_path = pathlib.Path(sys.argv[1])
if src_path.is_symlink() or not src_path.is_dir():
    sys.stderr.write(f"拒绝读取非法源技能根目录: {src_path}\n")
    sys.exit(1)
src = src_path.resolve()
slug = re.compile(r"^kelin-[a-z0-9-]+$")
args = sys.argv[2:]
if args == ["--all"]:
    names = sorted(p.name for p in src.iterdir() if p.name.startswith("kelin-"))
    if not names:
        sys.stderr.write(f"未在 {src} 下找到任何 kelin-* 技能目录\n")
        sys.exit(1)
else:
    names = args
for name in names:
    if not slug.fullmatch(name):
        sys.stderr.write(f"非法 skill 名称（必须匹配 kelin-[a-z0-9-]+）: {name}\n")
        sys.exit(2)
    cand = src / name
    if cand.is_symlink():
        sys.stderr.write(f"拒绝安装符号链接源技能目录: {cand}\n")
        sys.exit(1)
    if not cand.is_dir():
        sys.stderr.write(f"拒绝安装非目录源技能条目: {cand}\n")
        sys.exit(1)
    if cand.resolve().parent != src:
        sys.stderr.write(f"拒绝安装越界源技能目录: {cand}\n")
        sys.exit(1)
    skill_md = cand / "SKILL.md"
    if skill_md.is_symlink() or not skill_md.is_file():
        sys.stderr.write(f"源技能缺少有效 SKILL.md: {cand}\n")
        sys.exit(1)
    for dirpath, dirnames, filenames in os.walk(cand, followlinks=False, onerror=raise_walk_error):
        cur = pathlib.Path(dirpath)
        for entry in dirnames + filenames:
            child = cur / entry
            if child.is_symlink():
                sys.stderr.write(f"拒绝安装包含符号链接的源技能目录: {child}\n")
                sys.exit(1)
print(" ".join(names))
PY
}

copy_skills_filtered() {
  local src_dir="$1"
  local dst_root="$2"
  shift 2
  python3 - "$src_dir" "$dst_root" "$@" <<'PY' || return 1
import os, pathlib, re, shutil, sys
def raise_walk_error(err):
    raise err
src_root = pathlib.Path(sys.argv[1]).resolve()
dst_root = pathlib.Path(sys.argv[2]).resolve()
names = sys.argv[3:]
slug = re.compile(r"^kelin-[a-z0-9-]+$")
excluded = {"tests", "__pycache__"}

for name in names:
    if not slug.fullmatch(name):
        sys.exit(f"refuse invalid skill name: {name}")
    src_skill = src_root / name
    if src_skill.is_symlink() or not src_skill.is_dir() or src_skill.resolve().parent != src_root:
        sys.exit(f"refuse unsafe source skill dir: {src_skill}")
    skill_md = src_skill / "SKILL.md"
    if skill_md.is_symlink() or not skill_md.is_file():
        sys.exit(f"missing valid SKILL.md: {src_skill}")
    dst_skill = dst_root / name
    if dst_skill.is_symlink():
        dst_skill.unlink()
    elif os.path.lexists(dst_skill):
        resolved_dst = dst_skill.resolve()
        if resolved_dst.parent != dst_root:
            sys.exit(f"refuse deleting target outside destination: {dst_skill}")
        shutil.rmtree(resolved_dst) if resolved_dst.is_dir() else os.remove(resolved_dst)
    dst_skill.mkdir(parents=True, exist_ok=True)
    for dirpath, dirnames, filenames in os.walk(src_skill, followlinks=False, onerror=raise_walk_error):
        cur = pathlib.Path(dirpath)
        for entry in dirnames + filenames:
            if (cur / entry).is_symlink():
                sys.exit(f"refuse symlink inside source skill: {cur / entry}")
        dirnames[:] = [d for d in dirnames if d not in excluded]
        rel = cur.relative_to(src_skill)
        out_dir = dst_skill / rel if str(rel) != "." else dst_skill
        out_dir.mkdir(parents=True, exist_ok=True)
        for fname in filenames:
            shutil.copy2(cur / fname, out_dir / fname, follow_symlinks=False)
PY
}

if [[ $CLEAN_LEGACY -eq 1 ]]; then
  if [[ "$HOST" != "antigravity" || "$SCOPE" != "user" ]]; then
    echo "--clean-legacy 仅适用于 --host antigravity --scope user"
    exit 2
  fi
  LEGACY_DIR="$HOME/.gemini/antigravity-cli/skills"
  GUARD_OUT=$(guard_skills_dir "Antigravity" "$HOME" "$LEGACY_DIR") || exit 1
  read_guard_pair "$GUARD_OUT" || exit 1
  LEGACY_DIR="$GUARD_DEST"
  rc=0
  uninstall_skills_dir "$LEGACY_DIR" || rc=$?
  if [[ $rc -eq 0 ]]; then
    echo "旧版用户级 skills 清理完成（未动原生插件）。"
    exit 0
  elif [[ $rc -eq 3 ]]; then
    echo "未找到旧版安装清单 ${LEGACY_DIR}/${MANIFEST_NAME}，无需清理。"
    exit 0
  else
    exit "$rc"
  fi
fi

# Hermes 用户级默认安装原生插件到 ${HERMES_HOME:-~/.hermes}/plugins/kelin-stack（不修改 config.yaml）；指定 --subset 时装进 ${HERMES_HOME:-~/.hermes}/skills
if [[ "$HOST" == "hermes" && "$SCOPE" == "user" && -z "$SUBSET" ]]; then
  HERMES_SCRIPT="$REPO/skills/kelin-mode/scripts/install-hermes.mjs"
  [[ -f "$HERMES_SCRIPT" ]] || { echo "找不到 ${HERMES_SCRIPT}"; exit 2; }
  HERMES_BASE="${HERMES_HOME:-$HOME/.hermes}"
  if [[ $UNINSTALL -eq 1 ]]; then
    GUARD_OUT=$(guard_skills_dir "Hermes" "$HERMES_BASE" "$HERMES_BASE/skills") || exit 1
    read_guard_pair "$GUARD_OUT" || exit 1
    HERMES_SKILLS_DIR="$GUARD_DEST"
    REMOVED_ANY=0
    H_ARGS=(--repo "$REPO" --uninstall)
    [[ $DRY -eq 1 ]] && H_ARGS+=(--dry-run)
    rc=0
    node "$HERMES_SCRIPT" "${H_ARGS[@]}" || rc=$?
    if [[ $rc -eq 0 ]]; then
      REMOVED_ANY=1
    elif [[ $rc -ne 3 ]]; then
      exit "$rc"
    fi
    rc=0
    uninstall_skills_dir "$HERMES_SKILLS_DIR" || rc=$?
    if [[ $rc -eq 0 ]]; then
      REMOVED_ANY=1
    elif [[ $rc -ne 3 ]]; then
      exit "$rc"
    fi
    if [[ $REMOVED_ANY -eq 0 ]]; then
      echo "未找到可卸载的 Hermes 插件或安装清单，不动。"
    fi
    exit 0
  fi
  if [[ $LINK -eq 1 ]]; then
    echo "Hermes 完整插件模式不支持 --symlink（避免把 .git 和其他宿主清单暴露进插件目录）；请去掉 --symlink，或用 --subset / --scope project。"
    exit 2
  fi
  H_ARGS=(--repo "$REPO")
  [[ $DRY -eq 1 ]] && H_ARGS+=(--dry-run)
  exec node "$HERMES_SCRIPT" "${H_ARGS[@]}"
fi

# WorkBuddy 用户级默认安装完整原生插件市场目录（全量 skills + 生成 3 agents + 2 hooks，不修改 WorkBuddy 配置文件）；指定 --subset 时装进 ~/.workbuddy/skills
if [[ "$HOST" == "workbuddy" && "$SCOPE" == "user" && -z "$SUBSET" ]]; then
  WB_SCRIPT="$REPO/skills/kelin-mode/scripts/install-workbuddy.mjs"
  [[ -f "$WB_SCRIPT" ]] || { echo "找不到 ${WB_SCRIPT}"; exit 2; }
  if [[ $UNINSTALL -eq 1 ]]; then
    GUARD_OUT=$(guard_skills_dir "WorkBuddy" "$HOME" "$HOME/.workbuddy/skills") || exit 1
    read_guard_pair "$GUARD_OUT" || exit 1
    WB_SKILLS_DIR="$GUARD_DEST"
    REMOVED_ANY=0
    WB_ARGS=(--repo "$REPO" --uninstall)
    [[ $DRY -eq 1 ]] && WB_ARGS+=(--dry-run)
    rc=0
    node "$WB_SCRIPT" "${WB_ARGS[@]}" || rc=$?
    if [[ $rc -eq 0 ]]; then
      REMOVED_ANY=1
    elif [[ $rc -ne 3 ]]; then
      exit "$rc"
    fi
    rc=0
    uninstall_skills_dir "$WB_SKILLS_DIR" || rc=$?
    if [[ $rc -eq 0 ]]; then
      REMOVED_ANY=1
    elif [[ $rc -ne 3 ]]; then
      exit "$rc"
    fi
    if [[ $REMOVED_ANY -eq 0 ]]; then
      echo "未找到可卸载的 WorkBuddy 插件或安装清单，不动。"
    fi
    exit 0
  fi
  if [[ $LINK -eq 1 ]]; then
    echo "WorkBuddy 完整插件模式不支持 --symlink（避免把 .git 和 ZCode 的 hooks/hooks.json 暴露进插件目录）；请去掉 --symlink，或用 --subset / --scope project。"
    exit 2
  fi
  WB_ARGS=(--repo "$REPO")
  [[ $DRY -eq 1 ]] && WB_ARGS+=(--dry-run)
  exec node "$WB_SCRIPT" "${WB_ARGS[@]}"
fi

uninstall_agy_plugin_from() {
  local plugins_root="$1"
  local expected_mode="$2"
  local label="$3"
  local dest="$plugins_root/$PLUGIN_NAME"
  local lock_file="$plugins_root/.kelin-stack.lock"
  if [[ ! -e "$dest" && ! -L "$dest" ]]; then
    return 3
  fi
  python3 - "$plugins_root" "$dest" "$MANIFEST_NAME" "$lock_file" "$DRY" "$expected_mode" "$label" <<'PY' || return 1
import fcntl, json, os, pathlib, shutil, stat, sys
root = pathlib.Path(sys.argv[1]).resolve()
dest = pathlib.Path(sys.argv[2])
mf_name = sys.argv[3]
lock_path = pathlib.Path(sys.argv[4])
dry = sys.argv[5] == "1"
expected_mode = sys.argv[6]
label = sys.argv[7]

def open_lock(path_obj):
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path_obj, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"refuse non-regular lock file: {path_obj}")
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd
    except Exception:
        os.close(fd)
        raise

def verify():
    if not os.path.lexists(dest):
        return False
    if dest.is_symlink() or not dest.is_dir():
        sys.exit(f"refuse non-directory or symlink target: {dest}")
    if dest.resolve().parent != root or dest.name != "kelin-stack":
        sys.exit(f"refuse unexpected target: {dest}")
    mf = dest / mf_name
    if not os.path.lexists(mf) or mf.is_symlink() or not mf.is_file():
        sys.exit(f"missing or unsafe manifest: {mf}")
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception as err:
        sys.exit(f"unreadable manifest {mf}: {err}")
    if not isinstance(data, dict) or data.get("mode") != expected_mode:
        sys.exit(f"refuse non-plugin manifest (expected {expected_mode}): {mf}")
    return True

if dry:
    if verify():
        print(f"将卸载 {label} 插件目录: {dest}")
        print("(dry-run，未删除)")
    sys.exit(0)

root.mkdir(parents=True, exist_ok=True)
lock_fd = open_lock(lock_path)
try:
    if verify():
        print(f"将卸载 {label} 插件目录: {dest}")
        shutil.rmtree(dest)
        print(f"removed {dest}")
finally:
    os.close(lock_fd)
PY
  return 0
}

install_agy_plugin_to() {
  local plugins_root="$1"
  local manifest_mode="$2"
  shift 2
  local agy_skills=("$@")
  local dest="$plugins_root/$PLUGIN_NAME"
  local lock_file="$plugins_root/.kelin-stack.lock"

  mkdir -p "$plugins_root" || return 1
  STAGE="$(mktemp -d "$plugins_root/.kelin-stage.XXXXXX")" || return 1
  trap 'rm -rf "$STAGE" 2>/dev/null || true' EXIT

  mkdir -p "$STAGE/.antigravity-plugin" "$STAGE/hooks" "$STAGE/rules" "$STAGE/assets" "$STAGE/skills" "$STAGE/docs" || return 1
  cp "$REPO/.antigravity-plugin/plugin.json" "$STAGE/.antigravity-plugin/plugin.json" || return 1
  cp "$REPO/hooks.json" "$STAGE/hooks.json" || return 1
  cp "$REPO/hooks/session-start.mjs" "$STAGE/hooks/session-start.mjs" || return 1
  cp "$REPO/hooks/pre-tool-use.mjs" "$STAGE/hooks/pre-tool-use.mjs" || return 1
  cp "$REPO/rules/AGENTS.md" "$STAGE/rules/AGENTS.md" || return 1
  cp "$REPO/assets/logo.svg" "$STAGE/assets/logo.svg" || return 1
  if [[ -d "$REPO/assets/readme" ]]; then
    cp -R "$REPO/assets/readme" "$STAGE/assets/readme" || return 1
  fi
  for doc in README.md LICENSE NOTICE; do
    if [[ -f "$REPO/$doc" ]]; then
      cp "$REPO/$doc" "$STAGE/$doc" || return 1
    fi
  done
  for doc in skills.md support-matrix.md; do
    if [[ -f "$REPO/docs/$doc" ]]; then
      cp "$REPO/docs/$doc" "$STAGE/docs/$doc" || return 1
    fi
  done
  copy_skills_filtered "$SRC" "$STAGE/skills" "${agy_skills[@]}" || return 1

  python3 - "$plugins_root" "$dest" "$STAGE" "$MANIFEST_NAME" "$REPO/.antigravity-plugin/plugin.json" "$lock_file" "$manifest_mode" <<'PY' || return 1
import ctypes, datetime, errno, fcntl, json, os, pathlib, shutil, stat, sys

root = pathlib.Path(sys.argv[1]).resolve()
dest = pathlib.Path(sys.argv[2])
stage = pathlib.Path(sys.argv[3])
mf_name = sys.argv[4]
meta_file = pathlib.Path(sys.argv[5])
lock_path = pathlib.Path(sys.argv[6])
manifest_mode = sys.argv[7]

meta = json.loads(meta_file.read_text(encoding="utf-8"))
(stage / mf_name).write_text(json.dumps({
    "installed_at": datetime.date.today().isoformat(),
    "mode": manifest_mode,
    "version": meta.get("version", ""),
    "entries": [".antigravity-plugin", "hooks.json", "hooks", "skills", "rules", "assets", "docs"],
}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

def open_lock(path_obj):
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path_obj, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"refuse non-regular lock file: {path_obj}")
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd
    except Exception:
        os.close(fd)
        raise

def verify_existing():
    if not os.path.lexists(dest):
        return False
    if dest.is_symlink() or not dest.is_dir():
        sys.exit(f"跳过安装：{dest} 已存在且为符号链接或非目录，不覆盖。")
    if dest.resolve().parent != root or dest.name != "kelin-stack":
        sys.exit(f"跳过安装：异常目标路径 {dest}")
    mf = dest / mf_name
    if not os.path.lexists(mf) or mf.is_symlink() or not mf.is_file():
        sys.exit(f"跳过安装：{dest} 缺少有效安装清单 {mf_name}，不覆盖。")
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception as err:
        sys.exit(f"跳过安装：{mf} 无法解析（{err}），不覆盖。")
    if not isinstance(data, dict) or data.get("mode") != manifest_mode:
        sys.exit(f"跳过安装：{mf} 不是 {manifest_mode} 清单，不覆盖。")
    return True

def atomic_exchange(src_path, dst_path):
    if os.environ.get("KELIN_INSTALL_SIMULATE_SWAP_FAIL") == "1":
        raise OSError(errno.EIO, "simulated swap failure")
    src_b = os.fsencode(src_path)
    dst_b = os.fsencode(dst_path)
    if sys.platform == "darwin":
        libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        libc.renamex_np.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        libc.renamex_np.restype = ctypes.c_int
        RENAME_SWAP = 0x00000002
        if libc.renamex_np(src_b, dst_b, RENAME_SWAP) != 0:
            err = ctypes.get_errno()
            raise OSError(err, os.strerror(err))
        return
    if sys.platform.startswith("linux"):
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        libc.renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        libc.renameat2.restype = ctypes.c_int
        AT_FDCWD = -100
        RENAME_EXCHANGE = 2
        if libc.renameat2(AT_FDCWD, src_b, AT_FDCWD, dst_b, RENAME_EXCHANGE) != 0:
            err = ctypes.get_errno()
            raise OSError(err, os.strerror(err))
        return
    raise OSError(errno.ENOSYS, "atomic directory exchange unsupported on this platform")

lock_fd = open_lock(lock_path)
try:
    existed = verify_existing()
    if not existed:
        if os.environ.get("KELIN_INSTALL_SIMULATE_SWAP_FAIL") == "1":
            raise OSError(errno.EIO, "simulated swap failure")
        os.rename(stage, dest)
    else:
        atomic_exchange(stage, dest)
        shutil.rmtree(stage, ignore_errors=True)
finally:
    os.close(lock_fd)
PY

  trap - EXIT
  return 0
}

# T3 Code 用户级可插拔联动：安装通用工作流模板到 ${T3CODE_HOME:-~/.t3}/workflows，并同步 kelin-stack 到 T3 独立 Antigravity Profile（不改 settings.json）
if [[ "$HOST" == "t3code" ]]; then
  if [[ "$SCOPE" != "user" ]]; then
    echo "T3 Code 仅支持 --scope user（目标为 \${T3CODE_HOME:-~/.t3}）。" >&2
    exit 2
  fi
  if [[ $LINK -eq 1 ]]; then
    echo "T3 Code 模式不支持 --symlink；请去掉 --symlink。" >&2
    exit 2
  fi
  if [[ -n "$SUBSET" ]]; then
    echo "T3 Code 模式暂不支持 --subset（需同步完整工作流与 Antigravity 原生插件）。" >&2
    exit 2
  fi
  if [[ -n "$TARGET" ]]; then
    echo "T3 Code 模式不使用 --path，请改用环境变量 T3CODE_HOME 指定 T3 数据目录。" >&2
    exit 2
  fi

  T3_BASE="${T3CODE_HOME:-$HOME/.t3}"
  if [[ -L "$T3_BASE" ]]; then
    echo "拒绝操作 T3 Code 符号链接数据目录: ${T3_BASE}" >&2
    exit 1
  fi
  if [[ -e "$T3_BASE" && ! -d "$T3_BASE" ]]; then
    echo "拒绝操作 T3 Code 非目录路径: ${T3_BASE}" >&2
    exit 1
  fi

  T3_WF_MANIFEST=".kelin-t3-install.json"
  T3_AGY_HASH="ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32"
  T3_WF_DIR_RAW="$T3_BASE/workflows"

  GUARD_OUT=$(guard_skills_dir "T3Code" "$T3_BASE" "$T3_WF_DIR_RAW") || exit 1
  read_guard_pair "$GUARD_OUT" || exit 1
  T3_BASE="$GUARD_SCOPE"
  T3_WF_DIR="$GUARD_DEST"

  T3_AGY_ROOT_RAW="$T3_BASE/userdata/providers/antigravity/$T3_AGY_HASH/config/plugins"
  GUARD_OUT=$(guard_skills_dir "T3Code-Antigravity" "$T3_BASE" "$T3_AGY_ROOT_RAW") || exit 1
  read_guard_pair "$GUARD_OUT" || exit 1
  T3_AGY_PLUGINS_ROOT="$GUARD_DEST"
  T3_AGY_DEST="$T3_AGY_PLUGINS_ROOT/$PLUGIN_NAME"

  if [[ $UNINSTALL -eq 1 ]]; then
    REMOVED_ANY=0
    WF_MF="$T3_WF_DIR/$T3_WF_MANIFEST"
    if [[ -e "$WF_MF" || -L "$WF_MF" ]]; then
      python3 - "$T3_WF_DIR" "$T3_WF_MANIFEST" "$DRY" <<'PY' || exit 1
import fcntl, json, os, pathlib, re, stat, sys
wf_dir = pathlib.Path(sys.argv[1]).resolve()
mf_name = sys.argv[2]
dry = sys.argv[3] == "1"
mf = wf_dir / mf_name
lock_path = wf_dir / ".kelin-t3-workflows.lock"
slug = re.compile(r"^kelin-[a-z0-9-]+\.ts$")

def open_lock(path_obj):
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path_obj, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"refuse non-regular lock file: {path_obj}")
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd
    except Exception:
        os.close(fd)
        raise

def load_manifest():
    if mf.is_symlink() or not mf.is_file():
        sys.exit(f"拒绝卸载：{mf} 不是常规清单文件。")
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception as err:
        sys.exit(f"拒绝卸载：无法解析 {mf}（{err}）。")
    if not isinstance(data, dict) or data.get("mode") != "t3code-workflows" or not isinstance(data.get("entries"), list):
        sys.exit(f"拒绝卸载：{mf} 清单格式无效。")
    for item in data["entries"]:
        if not isinstance(item, str) or not slug.fullmatch(item):
            sys.exit(f"拒绝卸载：{mf} 包含非法工作流条目 {item!r}。")
    return data["entries"]

if dry:
    entries = load_manifest()
    print(f"将删除 T3 Code 受管工作流（位置: {wf_dir}）:")
    for e in entries:
        print("  -", e)
    print("(dry-run，未删除)")
    sys.exit(0)

lock_fd = open_lock(lock_path)
try:
    entries = load_manifest()
    print(f"将删除 T3 Code 受管工作流（位置: {wf_dir}）:")
    for e in entries:
        p = wf_dir / e
        if p.is_symlink():
            p.unlink()
            print("  removed symlink", e)
        elif p.exists():
            resolved = p.resolve()
            if resolved.parent != wf_dir or not resolved.is_file():
                sys.exit(f"拒绝删除异常工作流目标: {p}")
            resolved.unlink()
            print("  removed", e)
    mf.unlink()
finally:
    os.close(lock_fd)
PY
      REMOVED_ANY=1
    fi

    rc=0
    uninstall_agy_plugin_from "$T3_AGY_PLUGINS_ROOT" "t3code-antigravity-plugin" "T3 Code Antigravity" || rc=$?
    if [[ $rc -eq 0 ]]; then
      REMOVED_ANY=1
    elif [[ $rc -ne 3 ]]; then
      exit "$rc"
    fi

    if [[ $REMOVED_ANY -eq 0 ]]; then
      echo "未找到可卸载的 T3 Code 工作流或 Antigravity 插件清单，不动。"
    else
      echo "卸载完成。"
    fi
    exit 0
  fi

  T3_WF_SRC="$REPO/assets/t3-workflows"
  [[ -f "$REPO/.antigravity-plugin/plugin.json" ]] || { echo "找不到 ${REPO}/.antigravity-plugin/plugin.json"; exit 2; }
  [[ -f "$REPO/hooks.json" ]] || { echo "找不到 ${REPO}/hooks.json"; exit 2; }

  WF_LIST_STR=$(python3 - "$T3_WF_SRC" <<'PY' || exit $?
import pathlib, re, sys
src_path = pathlib.Path(sys.argv[1])
if src_path.is_symlink() or not src_path.is_dir():
    sys.stderr.write(f"找不到有效 T3 工作流源目录: {src_path}\n")
    sys.exit(1)
src = src_path.resolve()
slug = re.compile(r"^kelin-[a-z0-9-]+\.ts$")
names = []
for p in sorted(src.iterdir(), key=lambda x: x.name):
    if not slug.fullmatch(p.name):
        continue
    if p.is_symlink() or not p.is_file() or p.resolve().parent != src:
        sys.stderr.write(f"拒绝安装非法或软链源工作流文件: {p}\n")
        sys.exit(1)
    names.append(p.name)
if not names:
    sys.stderr.write(f"未在 {src} 找到任何 kelin-*.ts 工作流模板\n")
    sys.exit(1)
print(" ".join(names))
PY
  ) || exit $?
  read -ra WF_FILES <<< "$WF_LIST_STR"

  AGY_SKILLS_STR=$(validate_source_skills "$SRC" --all) || exit $?
  read -ra AGY_SKILLS <<< "$AGY_SKILLS_STR"
  SKILL_COUNT="${#AGY_SKILLS[@]}"

  echo "宿主: t3code  范围: ${SCOPE}（可插拔工作流 + 隔离 Antigravity 插件）"
  echo "T3 数据目录: ${T3_BASE}"
  echo "工作流目标: ${T3_WF_DIR}（${#WF_FILES[@]} 个模板: ${WF_FILES[*]}）"
  echo "Antigravity 隔离插件: ${T3_AGY_DEST}（${SKILL_COUNT} skills + rules/AGENTS.md + hooks.json）"
  echo "保护项: 不修改 ${T3_BASE}/userdata/settings.json；不覆盖清单外的用户自定义工作流"
  [[ $DRY -eq 1 ]] && { echo "(dry-run，未写入)"; exit 0; }

  # 先预检 Antigravity 目标状态（不写入），避免工作流更新后才因外部插件目录冲突失败
  python3 - "$T3_AGY_PLUGINS_ROOT" "$T3_AGY_DEST" "$MANIFEST_NAME" <<'PY' || exit 1
import json, os, pathlib, sys
root = pathlib.Path(sys.argv[1]).resolve()
dest = pathlib.Path(sys.argv[2])
mf_name = sys.argv[3]
if not os.path.lexists(dest):
    sys.exit(0)
if dest.is_symlink() or not dest.is_dir():
    sys.exit(f"跳过安装：{dest} 已存在且为符号链接或非目录，不覆盖。")
if dest.resolve().parent != root or dest.name != "kelin-stack":
    sys.exit(f"跳过安装：异常目标路径 {dest}")
mf = dest / mf_name
if not os.path.lexists(mf) or mf.is_symlink() or not mf.is_file():
    sys.exit(f"跳过安装：{dest} 缺少有效安装清单 {mf_name}，不覆盖。")
try:
    data = json.loads(mf.read_text(encoding="utf-8"))
except Exception as err:
    sys.exit(f"跳过安装：{mf} 无法解析（{err}），不覆盖。")
if not isinstance(data, dict) or data.get("mode") != "t3code-antigravity-plugin":
    sys.exit(f"跳过安装：{mf} 不是 t3code-antigravity-plugin 清单，不覆盖。")
PY

  install_agy_plugin_to "$T3_AGY_PLUGINS_ROOT" "t3code-antigravity-plugin" "${AGY_SKILLS[@]}" || exit 1

  mkdir -p "$T3_WF_DIR" || exit 1
  guard_skills_dir "T3Code" "$T3_BASE" "$T3_WF_DIR" >/dev/null || exit 1
  python3 - "$T3_WF_SRC" "$T3_WF_DIR" "$T3_WF_MANIFEST" "$REPO/.antigravity-plugin/plugin.json" "${WF_FILES[@]}" <<'PY' || exit 1
import datetime, fcntl, json, os, pathlib, re, shutil, stat, sys, tempfile
src_dir = pathlib.Path(sys.argv[1]).resolve()
dst_dir = pathlib.Path(sys.argv[2]).resolve()
mf_name = sys.argv[3]
meta_file = pathlib.Path(sys.argv[4])
wf_names = sys.argv[5:]
mf = dst_dir / mf_name
lock_path = dst_dir / ".kelin-t3-workflows.lock"
slug = re.compile(r"^kelin-[a-z0-9-]+\.ts$")

def open_lock(path_obj):
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path_obj, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"refuse non-regular lock file: {path_obj}")
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd
    except Exception:
        os.close(fd)
        raise

meta = json.loads(meta_file.read_text(encoding="utf-8"))
lock_fd = open_lock(lock_path)
try:
    owned = []
    if os.path.lexists(mf):
        if mf.is_symlink() or not mf.is_file():
            sys.exit(f"拒绝写入非常规工作流安装清单: {mf}")
        try:
            old = json.loads(mf.read_text(encoding="utf-8"))
        except Exception as err:
            sys.exit(f"工作流安装清单无法解析: {mf} ({err})")
        if not isinstance(old, dict) or old.get("mode") != "t3code-workflows" or not isinstance(old.get("entries"), list):
            sys.exit(f"工作流安装清单格式不匹配: {mf}")
        owned = [e for e in old["entries"] if isinstance(e, str) and slug.fullmatch(e)]
    owned_set = set(owned)
    installed = []
    for name in wf_names:
        src = src_dir / name
        dst = dst_dir / name
        if os.path.lexists(dst):
            if name not in owned_set:
                print(f"跳过工作流 {name}：目标已存在且不在本安装器清单里（不覆盖他人内容）")
                continue
            if dst.is_symlink() or not dst.is_file() or dst.resolve().parent != dst_dir:
                sys.exit(f"拒绝覆盖异常工作流目标: {dst}")
        fd, tmp_name = tempfile.mkstemp(prefix=".kelin-wf-", dir=str(dst_dir))
        os.close(fd)
        try:
            shutil.copyfile(src, tmp_name)
            os.chmod(tmp_name, 0o644)
            os.replace(tmp_name, dst)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        installed.append(name)

    selected_set = set(wf_names)
    for retired in sorted(e for e in owned_set if e not in selected_set):
        rp = dst_dir / retired
        if rp.is_symlink():
            rp.unlink()
        elif rp.exists() and rp.resolve().parent == dst_dir and rp.is_file():
            rp.unlink()

    manifest = {
        "installed_at": datetime.date.today().isoformat(),
        "mode": "t3code-workflows",
        "version": meta.get("version", ""),
        "entries": installed,
    }
    fd, tmp_mf = tempfile.mkstemp(prefix=".kelin-t3-mf-", dir=str(dst_dir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        os.replace(tmp_mf, mf)
    except Exception:
        try:
            os.unlink(tmp_mf)
        except OSError:
            pass
        raise
    print(f"已安装 T3 Code 工作流 ({len(installed)}): {', '.join(installed) if installed else '(无新增)'}")
finally:
    os.close(lock_fd)
PY

  echo "已同步 T3 Code 隔离 Antigravity 插件到: ${T3_AGY_DEST}"
  echo "可运行检查：agy plugin validate \"${T3_AGY_DEST}\" --strict"
  exit 0
fi

# Antigravity 用户级默认安装完整原生插件；指定 --subset 时装进全局 skills 目录
PLUGIN_MODE=0
if [[ "$HOST" == "antigravity" && "$SCOPE" == "user" && -z "$SUBSET" ]]; then
  PLUGIN_MODE=1
fi

if [[ $PLUGIN_MODE -eq 1 ]]; then
  PLUGINS_ROOT="$HOME/.gemini/config/plugins"
  DEST="$PLUGINS_ROOT/$PLUGIN_NAME"

  GUARD_OUT=$(guard_skills_dir "Antigravity" "$HOME" "$PLUGINS_ROOT") || exit 1
  read_guard_pair "$GUARD_OUT" || exit 1
  PLUGINS_ROOT="$GUARD_DEST"
  DEST="$PLUGINS_ROOT/$PLUGIN_NAME"

  if [[ $UNINSTALL -eq 1 ]]; then
    REMOVED_ANY=0
    rc=0
    uninstall_agy_plugin_from "$PLUGINS_ROOT" "antigravity-plugin" "Antigravity" || rc=$?
    if [[ $rc -eq 0 ]]; then
      REMOVED_ANY=1
    elif [[ $rc -ne 3 ]]; then
      exit "$rc"
    fi
    for skill_dir in "$HOME/.gemini/config/skills" "$HOME/.gemini/antigravity-cli/skills"; do
      GUARD_OUT=$(guard_skills_dir "Antigravity" "$HOME" "$skill_dir") || exit 1
      read_guard_pair "$GUARD_OUT" || exit 1
      skill_dir="$GUARD_DEST"
      rc=0
      uninstall_skills_dir "$skill_dir" || rc=$?
      if [[ $rc -eq 0 ]]; then
        REMOVED_ANY=1
      elif [[ $rc -ne 3 ]]; then
        exit "$rc"
      fi
    done
    if [[ $REMOVED_ANY -eq 0 ]]; then
      echo "未找到可卸载的 Antigravity 插件或安装清单，不动。"
    else
      echo "卸载完成。"
    fi
    exit 0
  fi

  if [[ $LINK -eq 1 ]]; then
    echo "Antigravity 完整插件模式不支持 --symlink（避免把 .git 和 ZCode 的 hooks/hooks.json 暴露进插件目录）；请去掉 --symlink，或用 --subset / --scope project。"
    exit 2
  fi

  [[ -f "$REPO/.antigravity-plugin/plugin.json" ]] || { echo "找不到 ${REPO}/.antigravity-plugin/plugin.json"; exit 2; }
  [[ -f "$REPO/hooks.json" ]] || { echo "找不到 ${REPO}/hooks.json"; exit 2; }

  AGY_SKILLS_STR=$(validate_source_skills "$SRC" --all) || exit $?
  read -ra AGY_SKILLS <<< "$AGY_SKILLS_STR"
  SKILL_COUNT="${#AGY_SKILLS[@]}"
  echo "宿主: ${HOST}  范围: ${SCOPE}（原生插件模式）"
  echo "目标目录: ${DEST}"
  echo "包含组件: manifest(.antigravity-plugin) + ${SKILL_COUNT} skills + rules/AGENTS.md + hooks.json + assets + docs"
  echo "排除项: .git、.kelin、.github、dev、tests、evals、agents、skills/*/tests、hooks/hooks.json（ZCode 专用）"
  if [[ -f "$HOME/.gemini/antigravity-cli/skills/$MANIFEST_NAME" ]]; then
    echo "提示：检测到旧版用户级目录 ${HOME}/.gemini/antigravity-cli/skills 仍有安装清单，可用 ./install.sh --host antigravity --scope user --clean-legacy 单独清理，不影响新装原生插件。"
  fi
  [[ $DRY -eq 1 ]] && { echo "(dry-run，未写入)"; exit 0; }

  install_agy_plugin_to "$PLUGINS_ROOT" "antigravity-plugin" "${AGY_SKILLS[@]}" || exit 1
  echo "已安装 Antigravity 原生插件到: ${DEST}"
  echo "可运行检查：agy plugin validate \"${DEST}\" --strict && agy plugin list"
  exit 0
fi

case "$HOST:$SCOPE" in
  codex:project) [[ -n "$TARGET" ]] || TARGET="$PWD"; SCOPE_ROOT="$TARGET"; DEST="$TARGET/.agents/skills" ;;
  codex:user) SCOPE_ROOT="$HOME"; DEST="$HOME/.agents/skills" ;;
  antigravity:project) [[ -n "$TARGET" ]] || TARGET="$PWD"; SCOPE_ROOT="$TARGET"; DEST="$TARGET/.agents/skills" ;;
  antigravity:user) SCOPE_ROOT="$HOME"; DEST="$HOME/.gemini/config/skills" ;;
  workbuddy:project) [[ -n "$TARGET" ]] || TARGET="$PWD"; SCOPE_ROOT="$TARGET"; DEST="$TARGET/.workbuddy/skills" ;;
  workbuddy:user) SCOPE_ROOT="$HOME"; DEST="$HOME/.workbuddy/skills" ;;
  hermes:project) [[ -n "$TARGET" ]] || TARGET="$PWD"; SCOPE_ROOT="$TARGET"; DEST="$TARGET/.hermes/skills" ;;
  hermes:user) SCOPE_ROOT="${HERMES_HOME:-$HOME/.hermes}"; DEST="$SCOPE_ROOT/skills" ;;
  *) echo "不支持的组合: host=${HOST} scope=${SCOPE}"; exit 2 ;;
esac
GUARD_OUT=$(guard_skills_dir "$HOST" "$SCOPE_ROOT" "$DEST") || exit 1
read_guard_pair "$GUARD_OUT" || exit 1
SCOPE_ROOT="$GUARD_SCOPE"
DEST="$GUARD_DEST"
[[ "$SCOPE" == "project" ]] && TARGET="$SCOPE_ROOT"

if [[ $UNINSTALL -eq 1 ]]; then
  rc=0
  uninstall_skills_dir "$DEST" || rc=$?
  if [[ $rc -eq 0 ]]; then
    echo "卸载完成。"
    exit 0
  elif [[ $rc -eq 3 ]]; then
    echo "未找到安装清单 ${DEST}/${MANIFEST_NAME}，本安装器没装过东西，不动。"
    exit 0
  else
    exit "$rc"
  fi
fi

[[ -d "$SRC" ]] || { echo "找不到 ${SRC}（要在 kelin-stack 仓库根运行）"; exit 2; }

# 选 skill 集合（全量与子集统一走严格源目录校验，拒绝软链/越界/缺 SKILL.md）
ALL_DIRS=()
SELECTED=()
if [[ -n "$SUBSET" ]]; then
  for d in "$SRC"/kelin-*/; do [[ -d "$d" ]] && ALL_DIRS+=("$(basename "$d")"); done
  RESOLVED=$(python3 - "$SRC" "$SUBSET" <<'PY' || exit 2
import pathlib, re, sys
src = pathlib.Path(sys.argv[1]).resolve()
wanted = [item.strip() for item in sys.argv[2].split(",") if item.strip()]
valid_slug = re.compile(r"^kelin-[a-z0-9-]+$")
deps = {
    "kelin-mode": ["kelin-agents", "kelin-audit", "kelin-ci", "kelin-map", "kelin-plan", "kelin-review", "kelin-ship", "kelin-verify", "kelin-verify-app"],
    "kelin-plan": ["kelin-delegate"],
    "kelin-delegate": ["kelin-plan"],
    "kelin-verify": ["kelin-review"],
    "kelin-review": ["kelin-mode"],
    "kelin-ship": ["kelin-review"],
    "kelin-release": ["kelin-review"],
    "kelin-correctness": ["kelin-review"],
    "kelin-ci": ["kelin-agents", "kelin-map", "kelin-verify", "kelin-review", "kelin-guard"],
}
seen = []
queue = list(wanted)
while queue:
    name = queue.pop(0)
    if name in seen:
        continue
    if not valid_slug.fullmatch(name):
        sys.stderr.write(f"非法 skill 名称（必须匹配 kelin-[a-z0-9-]+）: {name}\n")
        sys.exit(2)
    cand = src / name
    if cand.is_symlink() or not cand.is_dir() or cand.resolve().parent != src or (cand / "SKILL.md").is_symlink() or not (cand / "SKILL.md").is_file():
        sys.stderr.write(f"subset 里没有这个 skill: {name}\n")
        sys.exit(2)
    seen.append(name)
    for dep in deps.get(name, []):
        if dep not in seen and valid_slug.fullmatch(dep) and (src / dep / "SKILL.md").is_file():
            queue.append(dep)
print(" ".join(seen))
PY
  ) || exit 2
  read -ra SELECTED <<< "$RESOLVED"
  validate_source_skills "$SRC" "${SELECTED[@]}" >/dev/null || exit $?
else
  VALID_ALL=$(validate_source_skills "$SRC" --all) || exit $?
  read -ra ALL_DIRS <<< "$VALID_ALL"
  SELECTED=("${ALL_DIRS[@]}")
fi

echo "宿主: ${HOST}  范围: ${SCOPE}"
echo "目标目录: ${DEST}"
echo "将安装 ${#SELECTED[@]}/${#ALL_DIRS[@]} 个 skill: ${SELECTED[*]}"
echo "方式: $([[ $LINK -eq 1 ]] && echo symlink || echo copy)"
if [[ "$HOST" == "codex" ]]; then
  echo "排除项: hooks/hooks.json（ZCode 专用钩子不写入 Codex 目录）"
fi
if [[ -L "$DEST/$MANIFEST_NAME" ]]; then
  echo "拒绝写入符号链接安装清单: ${DEST}/${MANIFEST_NAME}" >&2
  exit 1
fi
if [[ -e "$DEST/$MANIFEST_NAME" && ! -f "$DEST/$MANIFEST_NAME" ]]; then
  echo "拒绝操作非文件安装清单: ${DEST}/${MANIFEST_NAME}" >&2
  exit 1
fi

OWNED=""
RETIRED_LIST=()
UNMANAGED_LIST=()
if [[ -f "$DEST/$MANIFEST_NAME" ]]; then
  OWNED=$(python3 - "$DEST/$MANIFEST_NAME" <<'PY' || exit 1
import json, pathlib, sys
mf = pathlib.Path(sys.argv[1])
data = json.loads(mf.read_text(encoding="utf-8"))
if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
    sys.exit(f"invalid manifest schema: {mf}")
print("\n".join(str(e) for e in data["entries"] if isinstance(e, str)))
PY
  ) || exit 1
fi

if [[ -z "$SUBSET" && -d "$DEST" ]]; then
  UPGRADE_PLAN=$(python3 - "$DEST" "$MANIFEST_NAME" ${SELECTED[@]+"${SELECTED[@]}"} <<'PY'
import json, pathlib, re, sys
dest = pathlib.Path(sys.argv[1])
mf = dest / sys.argv[2]
selected = set(sys.argv[3:])
slug = re.compile(r"^kelin-[a-z0-9-]+$")
owned = []
if mf.is_file() and not mf.is_symlink():
    data = json.loads(mf.read_text(encoding="utf-8"))
    if isinstance(data, dict) and isinstance(data.get("entries"), list):
        owned = [e for e in data["entries"] if isinstance(e, str) and slug.fullmatch(e)]
owned_set = set(owned)
retired = sorted(e for e in owned_set if e not in selected)
unmanaged = sorted(
    p.name for p in dest.iterdir()
    if slug.fullmatch(p.name) and p.name not in selected and p.name not in owned_set
)
print("RETIRED:" + " ".join(retired))
print("UNMANAGED:" + " ".join(unmanaged))
PY
  )
  while IFS= read -r line; do
    if [[ "$line" == RETIRED:* ]]; then
      val="${line#RETIRED:}"
      [[ -n "$val" ]] && read -ra RETIRED_LIST <<< "$val"
    elif [[ "$line" == UNMANAGED:* ]]; then
      val="${line#UNMANAGED:}"
      [[ -n "$val" ]] && read -ra UNMANAGED_LIST <<< "$val"
    fi
  done <<< "$UPGRADE_PLAN"
  if [[ ${#RETIRED_LIST[@]} -gt 0 ]]; then
    echo "将清理已退役的受管 skill 目录 (${#RETIRED_LIST[@]}): ${RETIRED_LIST[*]}"
  fi
  if [[ ${#UNMANAGED_LIST[@]} -gt 0 ]]; then
    echo "告警：检测到未在安装清单内的旧 kelin-* 目录（保留不删，请人工核对）: ${UNMANAGED_LIST[*]}" >&2
  fi
fi

[[ $DRY -eq 1 ]] && { echo "(dry-run，未写入)"; exit 0; }

mkdir -p "$DEST"
guard_skills_dir "$HOST" "$SCOPE_ROOT" "$DEST" >/dev/null || exit 1
INSTALLED=()
TO_COPY=()
for name in "${SELECTED[@]}"; do
  if [[ ! "$name" =~ ^kelin-[a-z0-9-]+$ ]]; then
    echo "拒绝安装非法 skill 名称: ${name}" >&2
    exit 2
  fi
  dst="$DEST/$name"
  if [[ -e "$dst" || -L "$dst" ]] && ! printf '%s\n' "$OWNED" | grep -qx "$name"; then
    echo "跳过 ${name}：目标已存在且不在本安装器清单里（不覆盖他人内容）"
    continue
  fi
  if [[ $LINK -eq 1 ]]; then
    if [[ -L "$dst" ]]; then
      rm -f "$dst"
    elif [[ -e "$dst" ]]; then
      python3 - "$DEST" "$name" <<'PY' || exit 1
import os, pathlib, shutil, sys
base = pathlib.Path(sys.argv[1]).resolve()
p = base / sys.argv[2]
resolved = p.resolve()
if resolved.parent != base:
    sys.exit(f"refuse deleting outside entry: {p}")
shutil.rmtree(resolved) if resolved.is_dir() else os.remove(resolved)
PY
    fi
    ln -s "$SRC/$name" "$dst"
  else
    TO_COPY+=("$name")
  fi
  INSTALLED+=("$name")
done
if [[ ${#TO_COPY[@]} -gt 0 ]]; then
  copy_skills_filtered "$SRC" "$DEST" "${TO_COPY[@]}" || exit 1
fi

if [[ -z "$SUBSET" && ${#RETIRED_LIST[@]} -gt 0 ]]; then
  guard_skills_dir "$HOST" "$SCOPE_ROOT" "$DEST" >/dev/null || exit 1
  python3 - "$SCOPE_ROOT" "$DEST" ${RETIRED_LIST[@]+"${RETIRED_LIST[@]}"} <<'PY' || exit 1
import os, pathlib, re, shutil, sys
scope = pathlib.Path(sys.argv[1])
dest = pathlib.Path(sys.argv[2])
if scope.is_symlink() or dest.is_symlink():
    sys.exit(f"refuse symlink scope or destination: {dest}")
scope_real = pathlib.Path(os.path.realpath(str(scope)))
base = pathlib.Path(os.path.realpath(str(dest)))
if base != dest or scope_real != scope or (base != scope_real and scope_real not in base.parents):
    sys.exit(f"refuse non-canonical or escaped destination: {dest}")
slug = re.compile(r"^kelin-[a-z0-9-]+$")
for name in sys.argv[3:]:
    if not slug.fullmatch(name):
        print("skip suspicious retired entry:", name)
        continue
    p = base / name
    if p.is_symlink():
        p.unlink()
        print("removed retired symlink", name)
        continue
    if p.exists():
        resolved = p.resolve()
        if resolved.parent != base:
            print("skip outside retired entry:", name)
            continue
        shutil.rmtree(resolved) if resolved.is_dir() else os.remove(resolved)
        print("removed retired", name)
PY
fi

FULL_INSTALL=0
[[ -z "$SUBSET" ]] && FULL_INSTALL=1
python3 - "$DEST/$MANIFEST_NAME" "$FULL_INSTALL" "${RETIRED_LIST[*]:-}" ${INSTALLED[@]+"${INSTALLED[@]}"} <<'PY'
import datetime, json, os, pathlib, sys, tempfile
mf = pathlib.Path(sys.argv[1])
full_install = sys.argv[2] == "1"
retired = set(sys.argv[3].split()) if sys.argv[3] else set()
installed = sys.argv[4:]
if mf.is_symlink():
    sys.exit(f"refuse symlink manifest: {mf}")
m = {"installed_at": datetime.date.today().isoformat(), "entries": installed}
if mf.exists():
    old = json.load(open(mf))
    old_entries = old.get("entries", [])
    if full_install:
        kept_old = [e for e in old_entries if e not in retired]
        m["entries"] = list(dict.fromkeys(kept_old + installed))
    else:
        m["entries"] = list(dict.fromkeys(old_entries + installed))
fd, tmp_name = tempfile.mkstemp(prefix=".kelin-manifest-", dir=str(mf.parent))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(m, ensure_ascii=False, indent=2) + "\n")
    os.replace(tmp_name, mf)
except Exception:
    try:
        os.unlink(tmp_name)
    except OSError:
        pass
    raise
print("manifest:", mf, "entries:", len(m["entries"]))
PY
echo "装好了。可选下一步：把 kelin 路由块写进 AGENTS："
if [[ "$HOST" == "codex" || "$HOST" == "antigravity" || "$HOST" == "hermes" ]]; then
  echo "  node \"$SRC/kelin-agents/scripts/ensure-workflow.mjs\" --global $HOST   # 用户级"
fi
echo "  node \"$SRC/kelin-agents/scripts/ensure-workflow.mjs\" \"${TARGET:-/path/to/project}/AGENTS.md\"  # 项目级（如指定了 --path）"
