"""Seznam držitelů vozů s kódem organizace (RICS / kód ERA) pro pole „Držitel vozu“ → data/drzitele.json.

Zdroj: registr kódů organizací Evropské agentury pro železnice (ERA), https://teleref.era.europa.eu/
(Download Organisation Codes). Od 1. 1. 2026 přiděluje kódy pro země EU ERA, kód je shodný s kódem RICS UIC.

Použití (na Macu, stačí standardní knihovna; stahuje se přes curl kvůli TLS starého Pythonu):
  python3 tools/drzitele.py               stáhne aktuální registr a přepíše data/drzitele.json
  python3 tools/drzitele.py soubor.xlsx   vezme už stažený soubor

Ve výstupu: [kód, název, zkratka, adresa, e-mail, telefon] – jen organizace s činností Vehicle Keeper
(bez zrušených kódů); adresa, e-mail a telefon jen skutečně vyplněné (ne „To be provided“).

Výkaz vozů: převzato ze Závad vozů (tools/drzitele.py) a od 10. 12. 2026 (verze 41) navíc s telefonem (sloupec Phone)
na přání uživatele – Závady telefon zatím nemají, seznam si proto Výkaz obnovuje sám. Po obnově spustit i
tools/znacky.py (kód držitele v registru značek se doplňuje z tohoto seznamu).
"""
import html
import io
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'data' / 'drzitele.json'
URL = 'https://teleref.era.europa.eu/DownloadOrganizationCodes.aspx'
ACTIVITIES = ('Vehicle Keeper',)  # držitel vozu = Vehicle Keeper (v protokolu „Držitel (příp. VKM)“)
PLACEHOLDER = re.compile(r'to ?be ?provided|not available|^n/?a$|^-+$', re.I)


def download():
    return subprocess.run(['curl', '-sL', '-m', '180', '-A', 'Mozilla/5.0', URL], capture_output=True, check=True).stdout


def rows(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    raw = z.read('xl/sharedStrings.xml').decode('utf-8')
    strings = [html.unescape(''.join(re.findall(r'<(?:x:)?t[^>]*>([^<]*)</(?:x:)?t>', s)))
               for s in re.findall(r'<(?:x:)?si>(.*?)</(?:x:)?si>', raw, re.S)]
    sheet = z.read('xl/worksheets/sheet1.xml').decode('utf-8')
    for r in re.findall(r'<(?:x:)?row[^>]*>(.*?)</(?:x:)?row>', sheet, re.S):
        cells = {}
        for col, attrs, inner in re.findall(r'<(?:x:)?c r="([A-Z]+)\d+"([^>]*?)(?:/>|>(.*?)</(?:x:)?c>)', r, re.S):
            v = re.search(r'<(?:x:)?v>(.*?)</(?:x:)?v>', inner or '')
            if v:
                cells[col] = strings[int(v.group(1))] if 't="s"' in attrs else html.unescape(v.group(1))
        yield cells


def clean(s):
    s = ' '.join((s or '').split())
    return '' if PLACEHOLDER.search(s) else s


def main():
    data = Path(sys.argv[1]).read_bytes() if len(sys.argv) > 1 else download()
    it = rows(data)
    head = next(it)
    if head.get('A') != 'Organisation Name' or head.get('C') != 'Code' or head.get('K') != 'Email' or head.get('L') != 'Phone':
        raise SystemExit(f'Neznámé sloupce registru: {head}')
    out = {}
    for c in it:
        code = (c.get('C') or '').strip().upper()
        if not re.fullmatch(r'[0-9A-Z]{4}', code) or not any(a in (c.get('O') or '') for a in ACTIVITIES):
            continue
        city = ' '.join(filter(None, [clean(c.get('H')), clean(c.get('I'))]))
        address = ', '.join(filter(None, [clean(c.get('G')), city, clean(c.get('J'))]))
        email = clean(c.get('K'))
        # vzor místo adresy („firstname.lastname@vr.fi“) a adresa na webový server („nvr@www.gysev.hu“) – v registru
        # 10. 12. 2026 u tří zahraničních držitelů; v kartě vozu by byly k ničemu
        if (not re.fullmatch(r'[^@\s]+@[^@\s]+\.[a-z]{2,}', email, re.I) or 'tobeprovided' in email.lower()
                or re.search(r'firstname|lastname|@www\.', email, re.I)):
            email = ''
        # telefon jen s aspoň 6 číslicemi (ne „0“, „-“), mezery a znaky jak jsou v registru
        phone = clean(re.sub(r'[\u200b-\u200f\u2066-\u2069\ufeff]', '', c.get('L') or ''))   # neviditelné znaky směru textu
        phone = re.sub(r'^(?:tel(?:efon)?|phone|t)\s*[.:]\s*', '', phone, flags=re.I)              # „tel:+46…“, „T: +40…“
        if len(re.sub(r'\D', '', phone)) < 6:
            phone = ''
        out[code] = [code, clean(c.get('A')), clean(c.get('B')), address, email, phone]
    items = sorted(out.values(), key=lambda x: x[0])
    OUT.write_text(json.dumps(items, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'{OUT.relative_to(ROOT)}: {len(items)} organizací, {OUT.stat().st_size // 1024} kB')


if __name__ == '__main__':
    main()
