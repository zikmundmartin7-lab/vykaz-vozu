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

Obnova běží sama jednou měsíčně na GitHubu (.github/workflows/znacky.yml): změněný soubor commitne a zveřejní,
telefony si ho vezmou bez nové verze aplikace (sw.js, FRESH). Ručně jen ke kontrole nebo když obnova selže.

Použití (na Macu, stačí standardní knihovna; stahuje se přes curl kvůli TLS starého Pythonu):
  python3 tools/znacky.py                 stáhne nejnovější registr a přepíše data/znacky.json
  python3 tools/znacky.py soubor.xlsx     vezme už stažený soubor
  python3 tools/znacky.py ... --kontrola soubor.csv   navíc vypíše všechna přiřazení ke kontrole
  python3 tools/znacky.py ... --zmeny soubor.txt      popis změn proti dosavadnímu souboru (zpráva commitu)
  python3 tools/znacky.py ... --vynutit   přepsat i starším seznamem nebo registrem o víc než 10 % menším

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
    """(název souboru, obsah, datum vydání ze stránky „201th list of VKMs (Updated 01.12.2026)“ nebo '')."""
    page = subprocess.run(['curl', '-sfL', '-m', '60', '-A', 'Mozilla/5.0', PAGE], capture_output=True, check=True).stdout.decode('utf-8', 'replace')
    links = set(re.findall(r'href="(https://www\.era\.europa\.eu/[^"]*iu-vkm-publiclist-(\d+)([a-z]?)\.xlsx)[^"]*"', page))
    if not links:
        raise SystemExit('Na stránce registru není odkaz na iu-vkm-publiclist-NNN.xlsx')
    url, num, _ = max(links, key=lambda x: (int(x[1]), x[2]))
    # datum v tabulce samé nebývá aktuální (201. seznam má v záhlaví „200/2026, 09.11.2026“), stránka ho uvádí u odkazu
    dates = [d for n, d in re.findall(r'(\d+)(?:st|nd|rd|th) list of VKMs[^(<]*\(Updated (\d\d\.\d\d\.\d{4})\)', page) if n == num]
    print(f'stahuji {url}')
    data = subprocess.run(['curl', '-sfL', '-m', '180', '-A', 'Mozilla/5.0', url], capture_output=True, check=True).stdout
    return url.rsplit('/', 1)[-1], data, max(dates, key=lambda d: d.split('.')[::-1]) if dates else ''


def number(file):
    m = re.search(r'(\d+)[a-z]?\.xlsx', file or '')   # iu-vkm-publiclist-201.xlsx → 201
    return int(m.group(1)) if m else None


def changes(old, new):
    """Rozdíl proti dosavadnímu data/znacky.json: (přibylé, ubylé, změněné) jako řádky textu, české a slovenské nahoře."""
    a = {x[0]: x[1:] for x in old.get('znacky', [])}
    b = {x[0]: x[1:] for x in new['znacky']}
    order = lambda k, v: (v[1] not in ('CZ', 'SK'), v[1], k)
    show = lambda k, v: f'{k} ({v[1]}) {v[0]}' + (f' [kód {v[2]}]' if v[2] else '')
    added = [f'+ {show(k, b[k])}' for k in sorted(set(b) - set(a), key=lambda k: order(k, b[k]))]
    removed = [f'- {show(k, a[k])}' for k in sorted(set(a) - set(b), key=lambda k: order(k, a[k]))]
    changed = [f'~ {show(k, a[k])} → {show(k, b[k])}' for k in sorted(set(a) & set(b), key=lambda k: order(k, b[k])) if a[k] != b[k]]
    return added, removed, changed


def message(old, doc):
    """Popis změny – zpráva commitu měsíční obnovy (.github/workflows/znacky.yml)."""
    added, removed, changed = changes(old, doc)
    what = (', '.join(t for t in (added and f'nové značky: {len(added)}', removed and f'zrušené: {len(removed)}',
                                  changed and f'jiný držitel nebo kód: {len(changed)}') if t)
            or 'značky beze změny (jen údaj o vydání)')
    lines = [f'Registr značek držitelů: {doc["vydani"]} – {what}; obnoveno automaticky', '',
             f'Zdroj: {doc["zdroj"]}. Dřív: {old.get("vydani") or "?"}, {len(old.get("znacky", []))} značek, '
             f'teď {len(doc["znacky"])}. Telefony si nový registr vezmou samy při příštím použití s internetem.']
    rest = added + removed + changed
    if rest:
        lines += [''] + rest[:80] + ([f'… a dalších {len(rest) - 80}'] if len(rest) > 80 else [])
    return '\n'.join(lines) + '\n'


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
    args, opts = [], {}
    argv = iter(sys.argv[1:])
    for a in argv:
        if a in ('--kontrola', '--zmeny'):
            opts[a] = next(argv)
        elif a == '--vynutit':
            opts[a] = True
        else:
            args.append(a)
    check, note, force = opts.get('--kontrola'), opts.get('--zmeny'), opts.get('--vynutit')
    file, data, updated = (Path(args[0]).name, Path(args[0]).read_bytes(), '') if args else latest()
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
    n = number(file)
    if not updated and issue and n == int(issue.group(1).split('/')[0]):
        updated = issue.group(2)
    vydani = (f'{n}. seznam ERA' + (f', {updated}' if updated else '')) if n else (f'{issue.group(1)}, {issue.group(2)}' if issue else '')
    doc = {'zdroj': f'ERA/OTIF Vehicle Keeper Marking Register, {PAGE} ({file})', 'vydani': vydani, 'znacky': out}

    # Pojistky – obnova běží jednou měsíčně sama (.github/workflows/znacky.yml) a zveřejní, co tu vznikne:
    # starší seznam, než jaký už je uložený, ani registr výrazně menší (změněný formát, useknutý soubor) nepřepíše data.
    old = json.loads(OUT.read_text(encoding='utf-8')) if OUT.exists() else {}
    before = number(old.get('zdroj'))
    if not force and before and n and n < before:
        raise SystemExit(f'Stažený {n}. seznam je starší než uložený {before}. – data/znacky.json nepřepsáno (--vynutit)')
    if not force and (len(out) < 1000 or len(out) < 0.9 * len(old.get('znacky', []))):
        raise SystemExit(f'Registr má jen {len(out)} značek (uloženo {len(old.get("znacky", []))}) – data/znacky.json '
                         'nepřepsáno; zkontrolovat ručně (--vynutit)')
    if note:
        Path(note).write_text(message(old, doc) if doc != old else 'beze změny\n', encoding='utf-8')
    if doc != old:
        print(message(old, doc).splitlines()[0])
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
