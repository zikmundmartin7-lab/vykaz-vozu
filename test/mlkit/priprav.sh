#!/bin/sh
# Připraví snímky pro měření do test/img/_mlkit/vstup: z každé sady čísel (cisla_wa, cisla_1103, cisla_archiv)
# originál jako <sada>__fotka__<jméno> a napodobený obraz skeneru 1056 × 1920 jako <sada>__obraz__<jméno>.
# Spuštění z kořene projektu: sh test/mlkit/priprav.sh
set -e
cd "$(dirname "$0")/.."
OUT=img/_mlkit/vstup
rm -rf "$OUT" && mkdir -p "$OUT"
for pair in wa:cisla_wa 1103:cisla_1103 archiv:cisla_archiv; do
  p=${pair%%:*}; d=img/${pair#*:}
  python3 -I -c "import json,sys; print('\n'.join(s['img'] for s in json.load(open(sys.argv[1]))))" "$d/samples.json" |
    while read -r f; do cp "$d/$f" "$OUT/${p}__fotka__$f"; done
  swift mlkit/obraz.swift "$d" "$OUT" "$p"
done
ls "$OUT" | wc -l
