#!/usr/bin/env bash
# Validate synthetic fixtures only. Keep both invoice content and validation reports local.
set -euo pipefail
tools=$(realpath "${1:?directory with validators and KoSIT ZIP}")
pair=$(realpath -m "${2:?absolute or relative fixture path without extension}")
out=$(dirname "$pair")
cd "$tools"
sha256sum --check <<'HASHES'
799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9  validator-1.6.3-standalone.jar
2530cd107c414511c5d0462ec10f886910395abfca820db82e83d70bf01221a8  xrechnung-3.0.2-validator-configuration-2026-08-31.zip
b1e6b4acc5ff0ea9458d3c57f21291f2614560a10e9ac9bb47df826b5b7641b0  mustang.jar
HASHES
config=$(mktemp -d)
trap 'rm -rf "$config"' EXIT
unzip -q xrechnung-3.0.2-validator-configuration-2026-08-31.zip -d "$config"
java -jar validator-1.6.3-standalone.jar -s "$config/scenarios.xml" -r "$config" -o "$out" "$pair.xml" >"$pair-kosit.log" 2>&1
grep 'Validation successful!' "$pair-kosit.log"
java -jar mustang.jar --action validate --source "$pair.pdf" --disable-file-logging >"$pair-mustang.xml" 2>"$pair-mustang.log"
python3 - "$pair-mustang.xml" <<'PY'
import sys
import xml.etree.ElementTree as ET
root = ET.parse(sys.argv[1])
for path in ('summary', 'pdf/summary', 'xml/summary'):
    if root.find(path).get('status') != 'valid':
        raise SystemExit('Validation failed for ' + path)
if not any(n.get('isCompliant') == 'true' and 'PDF/A-3b' in n.get('profileName', '') for n in root.iter()):
    raise SystemExit('Missing PDF/A-3b evidence')
for notice in root.iter('notice'):
    print(notice.text)
print('Mustang validated the XML, PDF/A-3b and hybrid invoice.')
PY
