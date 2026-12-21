#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IDE_BIN="${JETBRAINS_INSPECT_BIN:-/home/culton/.local/opt/jetbrains-ide/bin/inspect.sh}"
PROFILE="$ROOT/.idea/inspectionProfiles/Project_Default.xml"
OUT_DIR="${1:-/tmp/sightline_jb_inspect}"

if [ ! -x "$IDE_BIN" ]; then
  echo "ERROR: JetBrains inspect.sh not found at $IDE_BIN" >&2
  echo "Set JETBRAINS_INSPECT_BIN=/path/to/pycharm-community/bin/inspect.sh" >&2
  exit 2
fi

mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR"/*.xml

"$IDE_BIN" "$ROOT" "$PROFILE" "$OUT_DIR" -d "$ROOT/sightline" -v1

python3 - "$OUT_DIR" <<'PY'
import sys, xml.etree.ElementTree as ET
from pathlib import Path

out_dir = Path(sys.argv[1])
problems = []
for xml_file in sorted(out_dir.glob("*.xml")):
    if xml_file.name == ".descriptions.xml":
        continue
    tree = ET.parse(xml_file)
    for prob in tree.getroot().findall("problem"):
        sev_el = prob.find("problem_class")
        sev = sev_el.attrib.get("severity", "INFO") if sev_el is not None else "INFO"
        if sev in ("ERROR", "WARNING"):
            file_el = prob.find("file")
            line_el = prob.find("line")
            desc_el = prob.find("description")
            problems.append((
                sev,
                xml_file.stem,
                file_el.text if file_el is not None else "",
                line_el.text if line_el is not None else "?",
                desc_el.text if desc_el is not None else "",
            ))

print(f"JetBrains headless inspection complete: {len(problems)} ERROR/WARNING findings")
for item in problems:
    print(f"  [{item[0]}] {item[1]} {item[2]}:{item[3]} -> {item[4]}")
sys.exit(1 if problems else 0)
PY
