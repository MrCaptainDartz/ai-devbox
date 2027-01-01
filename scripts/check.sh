#!/usr/bin/env bash
# Local pre-deploy validation: TypeScript (client + server), Paseo plugin rules,
# shell syntax, Python AST (standalone + Jinja + embedded blocks), and Ansible syntax.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

step() { printf '\n==> %s\n' "$1"; }

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  step "Git whitespace & conflict markers"
  git diff --check
  git diff --cached --check
fi

step "TypeScript typecheck (paseo-msb client & server)"
CHECK_DIR="$ROOT/scripts/plugin-check"
TSC="$CHECK_DIR/node_modules/.bin/tsc"
STAMP="$CHECK_DIR/node_modules/.pkg-stamp"
if [ ! -x "$TSC" ] || [ ! -f "$STAMP" ] || [ "$CHECK_DIR/package.json" -nt "$STAMP" ]; then
  npm --prefix "$CHECK_DIR" install --no-package-lock --ignore-scripts --no-audit --no-fund
  touch "$STAMP"
fi
"$TSC" -p "$CHECK_DIR/tsconfig.client.json" --noEmit
"$TSC" -p "$CHECK_DIR/tsconfig.server.json" --noEmit
echo "OK: client and server typechecks passed"

step "Paseo plugin RN/DOM & Ansible manifest checks"
PLUGIN_DIR="ansible/roles/paseo_server/files/paseo-msb"
if grep -rnE "document\.|window\.|localStorage|navigator\.|<(div|span|p|a|button|input|textarea|select|option|form|label|img|svg|path|canvas|video|audio|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|section|article|header|footer|main|nav|aside|pre|code|strong|em|br|hr)[ />]|</[a-z]+>|className=|onClick=" "$PLUGIN_DIR/client" "$PLUGIN_DIR/index.client.tsx"; then
  echo "ERROR: DOM/HTML usage found in Paseo client UI" >&2
  exit 1
fi
python3 - "$PLUGIN_DIR" "ansible/roles/paseo_server/tasks/main.yml" <<'PY'
import json, os, re, sys

plugin_dir, tasks_yml = sys.argv[1], sys.argv[2]
with open(os.path.join(plugin_dir, "paseo-plugin.json"), encoding="utf-8") as fh:
    manifest = json.load(fh)
assert manifest.get("id") == "paseo-msb", "unexpected plugin id"

with open(tasks_yml, encoding="utf-8") as fh:
    tasks_text = fh.read()

missing = []
for dirpath, _dirs, files in os.walk(plugin_dir):
    for name in sorted(files):
        if name == ".DS_Store":
            continue
        rel = os.path.relpath(os.path.join(dirpath, name), plugin_dir).replace(os.sep, "/")
        if not re.search(rf"^\s*-\s+{re.escape(rel)}\s*$", tasks_text, re.M):
            missing.append(rel)
if missing:
    sys.stderr.write(f"ERROR: plugin file(s) not listed in {tasks_yml}: {', '.join(missing)}\n")
    sys.exit(1)

def check_stub_keys(tpl_path: str, stub_path: str, pattern: str, label: str) -> None:
    with open(tpl_path, encoding="utf-8") as fh:
        tpl_keys = set(re.findall(pattern, fh.read(), re.M))
    with open(stub_path, encoding="utf-8") as fh:
        stub_keys = set(re.findall(pattern, fh.read(), re.M))
    missing = sorted(tpl_keys - stub_keys)
    extra = sorted(stub_keys - tpl_keys)
    if missing or extra:
        if missing:
            sys.stderr.write(f"ERROR: {label} stub missing keys from {tpl_path}: {', '.join(missing)}\n")
        if extra:
            sys.stderr.write(f"ERROR: {label} stub has stale keys absent from {tpl_path}: {', '.join(extra)}\n")
        sys.exit(1)

check_stub_keys(
    "ansible/roles/paseo_server/templates/paseo-msb/shared/config.ts.j2",
    "scripts/plugin-check/stubs/shared/config.ts",
    r"^export const ([A-Z0-9_]+)\b",
    "shared/config",
)
check_stub_keys(
    "ansible/roles/paseo_server/templates/paseo-msb/server/config.ts.j2",
    "scripts/plugin-check/stubs/server/config.ts",
    r"^  ([a-zA-Z0-9_]+):",
    "server/config",
)
print("OK: RN/DOM clean, paseo-plugin.json valid, Ansible manifest & config stubs aligned")
PY

step "Shell syntax & Python AST checks"
python3 - <<'PY'
import ast, os, re, subprocess, sys, tempfile

JINJA_COMMENT_RE = re.compile(r"\{#.*?#\}", re.S)
JINJA_BLOCK_RE = re.compile(r"\{%-?.*?-?%\}", re.S)
JINJA_EXPR_RE = re.compile(r"\{\{.*?\}\}", re.S)

def neutralize_shell_jinja(src: str) -> str:
    s = JINJA_COMMENT_RE.sub("", src)
    s = JINJA_BLOCK_RE.sub("", s)
    return JINJA_EXPR_RE.sub("placeholder", s)

def neutralize_python_jinja(src: str) -> str:
    s = JINJA_COMMENT_RE.sub("", src)
    s = JINJA_BLOCK_RE.sub("", s)
    # Replace quoted Jinja expressions inside quotes with plain strings, bare ones with 0.
    def repl(m: re.Match[str]) -> str:
        text = m.group(0)
        if "| to_json" in text:
            return "[]" if "list" in text or "packages" in text or "models" in text else '""'
        if "| int" in text:
            return "0"
        if "| bool" in text:
            return "True"
        return '"placeholder"'
    # Replace string literals containing Jinja expressions without crossing string boundaries.
    s = re.sub(
        r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'',
        lambda m: (f'{m.group(0)[0]}placeholder{m.group(0)[0]}' if "{{" in m.group(0) else m.group(0)),
        s,
    )
    return JINJA_EXPR_RE.sub(repl, s)

sh_files, py_files, embedded_count = [], [], 0

for root in ("scripts", "image", "ansible"):
    if not os.path.isdir(root):
        continue
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__", ".git")]
        for name in sorted(files):
            path = os.path.join(dirpath, name)
            if name.endswith(".sh"):
                sh_files.append((path, False))
            elif name.endswith(".py"):
                py_files.append((path, False))
            elif name.endswith(".j2"):
                with open(path, encoding="utf-8", errors="ignore") as fh:
                    first = fh.readline()
                if re.match(r"^#!.*\b(ba)?sh\b", first):
                    sh_files.append((path, True))
                elif re.match(r"^#!.*\bpython3?\b", first):
                    py_files.append((path, True))

with tempfile.TemporaryDirectory() as tmp:
    for idx, (path, is_j2) in enumerate(sh_files):
        with open(path, encoding="utf-8") as fh:
            raw = fh.read()
        code = neutralize_shell_jinja(raw) if is_j2 else raw
        tmp_sh = os.path.join(tmp, f"s{idx}.sh")
        with open(tmp_sh, "w", encoding="utf-8") as fh:
            fh.write(code)
        res = subprocess.run(["bash", "-n", tmp_sh], capture_output=True, text=True)
        if res.returncode != 0:
            sys.stderr.write(f"bash -n failed for {path}:\n{res.stderr}\n")
            sys.exit(1)
        for bi, block in enumerate(re.findall(r"<<'PY'[^\n]*\n(.*?)\nPY[ \t]*(?=\n|$)", code, flags=re.S), 1):
            try:
                ast.parse(block, filename=f"{path}#py{bi}")
            except SyntaxError as exc:
                sys.stderr.write(f"Python AST error in {path}#py{bi}: {exc}\n")
                sys.exit(1)
            embedded_count += 1

for path, is_j2 in py_files:
    with open(path, encoding="utf-8") as fh:
        raw = fh.read()
    code = neutralize_python_jinja(raw) if is_j2 else raw
    try:
        ast.parse(code, filename=path)
    except SyntaxError as exc:
        sys.stderr.write(f"Python AST error in {path}: {exc}\n")
        sys.exit(1)

print(f"OK: {len(sh_files)} shell scripts/templates, {len(py_files)} Python files/templates, {embedded_count} embedded Python blocks")
PY

step "Ansible playbook syntax checks"
INV="ansible/inventory/inventory.yml"
[ -f "$INV" ] || INV="ansible/inventory/inventory.yml.example"
ansible-playbook -i "$INV" ansible/playbook.yml --syntax-check
ansible-playbook -i "$INV" ansible/audit.yml --syntax-check

printf '\nAll checks passed.\n'
