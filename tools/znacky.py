"""Značky držitelů vozů (VKM) → data/znacky.json pro rozpoznání držitele skenerem (js/holders.js).

Zdroj: registr značek držitelů vozidel (Vehicle Keeper Marking Register) Evropské agentury pro železnice (ERA)
a OTIF, https://www.era.europa.eu/domains/registers/vkm_en – vychází měsíčně (iu-vkm-publiclist-NNN.xlsx).
Značka (2–5 písmen) je na voze vedle čísla za kódem státu registrace („CZ-ČDC“) a určuje držitele vozidla tak,
jak je zapsaný v národním registru vozidel.

Kód držitele (RICS / kód ERA) se doplní ze seznamu držitelů data/drzitele.json (kopie ze Závad vozů), jen když
v něm je stejná firma: stejný stát a stejný celý název bez právní formy a interpunkce. Shoda začátku názvu
nestačí (9. 12. 2026: METRANS Rail s.r.o. ≠ METRANS, a.s., PKP CARGO SERVICE ≠ PKP CARGO, ATLAS Rostock ≠ ATLAS).
Seznam Závad zná u firmy jen zkratku z registru organizací – ta se se značkou na voze shoduje jen někdy
(ověřeno 9. 12. 2026: ze 952 shod zkratka = značka asi 126 jiná firma, např. MTR = METRANS Rail, ne MTR Nordic).

Použití (na Macu, stačí standardní knihovna; stahuje se přes curl kvůli TLS starého Pythonu):
  python3 tools/znacky.py                 stáhne nejnovější registr a přepíše data/znacky.json
  python3 tools/znacky.py soubor.xlsx     vezme už stažený soubor
  python3 tools/znacky.py ... --kontrola soubor.csv   navíc vypíše všechna přiřazení ke kontrole

Výstup: { zdroj, vydani, znacky: [[značka, název držitele z registru, stát držitele, kód ze seznamu Závad nebo „“]] }
– jen značky „in use“. Značka latinkou (ČDC → CDC, jak ji hledá js/holders.js); národní podoba, která se od ní liší
i jinak než diakritikou a jde napsat latinkou (bulharské „EBPO“ u EVRO), je navíc jako další řádek se stejným držitelem.
Název ze seznamu Závad si aplikace najde podle kódu.
"""
import csv
import html
import io
import json
import re
import subprocess
import sys
import unicodedata
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'data' / 'znacky.json'
HOLDERS = ROOT / 'data' / 'drzitele.json'
PAGE = 'https://www.era.europa.eu/domains/registers/vkm_en'

# stát z registru značek (ISO 3166, u Řecka EL, u Británie UK) → stát v adrese seznamu držitelů
COUNTRY = {
    'AL': 'Albania', 'AT': 'Austria', 'BE': 'Belgium', 'BG': 'Bulgaria', 'CH': 'Switzerland', 'CZ': 'Czechia',
    'DE': 'Germany', 'DK': 'Denmark', 'EE': 'Estonia', 'EL': 'Greece', 'ES': 'Spain', 'FI': 'Finland', 'FR': 'France',
    'HR': 'Croatia', 'HU': 'Hungary', 'IE': 'Ireland', 'IT': 'Italy', 'LT': 'Lithuania', 'LU': 'Luxembourg',
    'LV': 'Latvia', 'NL': 'Netherlands', 'NO': 'Norway', 'PL': 'Poland', 'PT': 'Portugal', 'RO': 'Romania',
    'RS': 'Serbia', 'SE': 'Sweden', 'SI': 'Slovenia', 'SK': 'Slovakia', 'UA': 'Ukraine',
    'UK': 'United Kingdom of Great Britain and Northern Ireland (the)',
}
# slova, která o firmě nic neříkají (právní forma, spojky) – stejně jako NOISE v js/holders.js
NOISE = set('as gmbh ag sa sas spa srl sro spol sp oo kft zrt nv bv ab oy oyj ltd limited co kg mbh ges eood ad doo '
            'plc inc se und and et'.split())


def fold(s):
    s = unicodedata.normalize('NFD', s or '').encode('ascii', 'ignore').decode().lower()
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def squash(s):
    return ''.join(w for w in fold(s).split() if len(w) > 1 and w not in NOISE)


def latest():
    page = subprocess.run(['curl', '-sL', '-m', '60', '-A', 'Mozilla/5.0', PAGE], capture_output=True, check=True).stdout.decode('utf-8', 'replace')
    links = set(re.findall(r'href="(https://www\.era\.europa\.eu/[^"]*iu-vkm-publiclist-(\d+)([a-z]?)\.xlsx)[^"]*"', page))
    if not links:
        raise SystemExit('Na stránce registru není odkaz na iu-vkm-publiclist-NNN.xlsx')
    url = max(links, key=lambda x: (int(x[1]), x[2]))[0]
    print(f'stahuji {url}')
    return url.rsplit('/', 1)[-1], subprocess.run(['curl', '-sL', '-m', '180', '-A', 'Mozilla/5.0', url], capture_output=True, check=True).stdout


def rows(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    raw = z.read('xl/sharedStrings.xml').decode('utf-8')
    strings = [html.unescape(''.join(re.findall(r'<(?:x:)?t[^>]*>([^<]*)</(?:x:)?t>', s)))
               for s in re.findall(r'<(?:x:)?si>(.*?)</(?:x:)?si>', raw, re.S)]
    sheet = z.read('xl/worksheets/sheet1.xml').decode('utf-8')   # značky v abecedním pořadí
    for r in re.findall(r'<(?:x:)?row[^>]*>(.*?)</(?:x:)?row>', sheet, re.S):
        cells = {}
        for col, attrs, inner in re.findall(r'<(?:x:)?c r="([A-Z]+)\d+"([^>]*?)(?:/>|>(.*?)</(?:x:)?c>)', r, re.S):
            v = re.search(r'<(?:x:)?v>(.*?)</(?:x:)?v>', inner or '')
            if v:
                cells[col] = strings[int(v.group(1))] if 't="s"' in attrs else html.unescape(v.group(1))
        yield {k: ' '.join(v.split()) for k, v in cells.items()}


def link(name, country, holders):
    """Kód a název ze seznamu Závad pro držitele z registru: stejný stát a celý název (bez právní formy)."""
    land = COUNTRY.get(country)
    key = squash(name)
    if not land or len(key) < 2:
        return None
    same = [h for h in holders if (h[3] or '').endswith(land)]
    exact = [h for h in same if squash(h[1]) == key]
    if not exact:
        # „WASCOSA AG, Luzern“: za poslední čárkou jen jedno slovo bez právní formy (sídlo) – zkusit název bez něj
        head, _, tail = name.rpartition(',')
        if head and len(fold(tail).split()) == 1 and fold(tail) not in NOISE and len(fold(tail)) > 2:
            exact = [h for h in same if squash(h[1]) == squash(head)]
    return exact[0] if len(exact) == 1 else None   # víc firem se stejným názvem – nepřiřazovat


def main():
    args = [a for a in sys.argv[1:] if a != '--kontrola']
    check = sys.argv[sys.argv.index('--kontrola') + 1] if '--kontrola' in sys.argv else None
    if check:
        args.remove(check)
    file, data = (Path(args[0]).name, Path(args[0]).read_bytes()) if args else latest()
    it = list(rows(data))
    issue = re.search(r'(\d+/\d{4}).*?(\d{2}\.\d{2}\.\d{4})', it[0].get('A', ''))
    hdr = next((i for i, r in enumerate(it) if r.get('B') == 'VKM National' and r.get('C') == 'VKM Latin'), None)
    if hdr is None or not (it[hdr].get('D') or '').startswith('Keeper Name') or not (it[hdr].get('F') or '').startswith('Status'):
        raise SystemExit(f'Neznámé sloupce registru: {it[hdr] if hdr is not None else it[:10]}')
    holders = json.loads(HOLDERS.read_text(encoding='utf-8'))
    used = [r for r in it[hdr + 1:] if r.get('F') == 'in use' and re.fullmatch(r'[A-Z]{2,5}', (r.get('C') or '').upper())]
    latins = {r['C'].upper() for r in used}
    out, seen, report = [], set(), []
    for r in used:
        latin = r['C'].upper()
        if latin in seen:
            continue
        name, country = r.get('D') or '', r.get('E') or ''
        h = link(name, country, holders)
        keys = [latin]
        for part in (r.get('B') or '').split('/'):
            alias = fold(part).replace(' ', '').upper()
            if re.fullmatch(r'[A-Z]{2,5}', alias) and len(alias) == len(part.strip()) and alias not in latins | seen | set(keys):
                keys.append(alias)
        for k in keys:
            seen.add(k)
            out.append([k, name, country, h[0] if h else ''])
            report.append([k, r.get('B') or '', name, country, h[0] if h else '', h[1] if h else ''])
    doc = {'zdroj': f'ERA/OTIF Vehicle Keeper Marking Register, {PAGE} ({file})',
           'vydani': f'{issue.group(1)}, {issue.group(2)}' if issue else '', 'znacky': out}
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    linked = sum(1 for x in out if x[3])
    print(f'{OUT.relative_to(ROOT)}: {len(out)} značek (vydání {doc["vydani"]}), s kódem ze seznamu držitelů {linked}, '
          f'{OUT.stat().st_size // 1024} kB')
    if check:
        report.sort(key=lambda x: (x[3] not in ('CZ', 'SK'), x[3], x[0]))   # české a slovenské nahoře
        with open(check, 'w', newline='', encoding='utf-8-sig') as f:        # BOM, ať Excel pozná UTF-8
            w = csv.writer(f, delimiter=';')
            w.writerow(['značka', 'národní', 'držitel podle registru', 'stát', 'kód ze seznamu Závad', 'název ve seznamu Závad'])
            w.writerows(report)
        print(f'kontrola: {check}')


if __name__ == '__main__':
    main()
