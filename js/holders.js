// Držitelé vozů s kódem organizace (RICS / kód ERA, 4 znaky) pro pole „Držitel vozu“ a protokol o poškození.
// Seznam data/drzitele.json je z registru kódů organizací ERA (tools/drzitele.py, jen činnost Vehicle Keeper);
// je v paměti telefonu se zbytkem aplikace (sw.js), takže doplňování funguje i bez signálu.
// Převzato ze Závad vozů (js/holders.js, tools/drzitele.py). Seznam si Výkaz od verze 41 obnovuje sám
// (tools/drzitele.py – navíc s telefonem, Závady ho zatím nemají). Výkaz vozů má navíc rozpoznání držitele
// z přečteného textu (holderReader níže), které Závady nemají.

let holders = null;

/** Seznam [{ code, name, short, address, email, phone }] (načte se jednou). */
export function loadHolders() {
  holders ??= fetch(new URL('../data/drzitele.json', import.meta.url))
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((d) => d.map(([code, name, short, address, email, phone = '']) => ({ code, name, short, address, email, phone, key: fold(`${name} ${short}`) })))
    .catch((e) => {
      holders = null;                        // příště zkusit znovu
      throw e;
    });
  return holders;
}

const fold = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Kód držitele z textu: 4 číslice nebo písmena (velkými). */
export const normCode = (s) => (s ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 4);

export async function holderByCode(code) {
  const c = normCode(code);
  if (c.length !== 4) return null;
  return (await loadHolders()).find((h) => h.code === c) ?? null;
}

/** Držitelé podle názvu nebo zkratky (každé slovo musí sedět na začátek slova), nejvýš max. */
export async function searchHolders(text, max = 5) {
  const words = fold(text).split(' ').filter(Boolean);
  if (!words.length || words.join('').length < 2) return [];
  const list = await loadHolders();
  const hits = [];
  for (const h of list) {
    const k = ` ${h.key}`;
    if (words.every((w) => k.includes(` ${w}`))) hits.push(h);
  }
  // Česká a slovenská organizace dřív (nejčastější držitelé u nás), pak kratší název
  const home = (h) => (/Czechia|Slovakia/.test(h.address) ? 0 : 1);
  hits.sort((a, b) => home(a) - home(b) || a.name.length - b.name.length);
  return hits.slice(0, max);
}

// ───── Rozpoznání držitele z nápisů na voze (jen Výkaz vozů, verze 37, značky z registru ERA od verze 38) ─────
// Značka držitele (VKM, „CZ-ČDC“ u čísla vozu) určuje držitele podle registru značek ERA/OTIF – data/znacky.json
// (tools/znacky.py, kód doplněný ze seznamu Závad, když tam je stejná firma). Zkratka v seznamu Závad je z registru
// organizací a se značkou se shoduje jen někdy (ve v37: CZ-MTR → „MTR Nordic AB“ místo METRANS Rail). Držitel se pozná
// podle:
//  1. značky, ke které vozmistr už jednou vybral držitele ze seznamu (pamatuje se v telefonu, learnMark),
//  2. značky v registru značek (název ze seznamu Závad, když má držitel kód, jinak název z registru),
//  3. názvu firmy z nápisu s adresou držitele („BLG AutoRail GmbH“, „Chládek a Tintěra a.s.“).
// Značka, kterou registr nezná (špatně přečtená nebo nová), se jen ukáže.

// Kód státu registrace před značkou (mezinárodní poznávací značky, TSI: „CZ-ČDC“, „D-DB“, „A-RCW“, „CH-WASCO“).
// Stát držitele v registru může být jiný (SK-LTB = LOKO TRANS z Česka), proto se značka hledá bez něj.
const VKM_COUNTRY = ['A', 'B', 'BG', 'BIH', 'BY', 'CH', 'CZ', 'D', 'DK', 'E', 'EST', 'F', 'FIN', 'GB', 'GR', 'H', 'HR', 'I',
  'IRL', 'L', 'LT', 'LV', 'MK', 'MNE', 'N', 'NL', 'P', 'PL', 'RO', 'RUS', 'S', 'SK', 'SLO', 'SRB', 'TR', 'UA'];
// Značka = 2–5 písmen za kódem státu a pomlčkou; za ní nesmí pokračovat písmeno ani další pomlčka („KE-GP-A“ je brzda).
// Před kódem státu smí být číslice („80D-DB“ – kód státu z čísla vozu nalepený na značku).
const VKM = new RegExp(`(?:^|[^A-Za-zÀ-ž])(${VKM_COUNTRY.join('|')})\\s?-\\s?([A-ZÀ-Ž]{2,5})(?![A-Za-zÀ-ž-])`, 'g');

// Slova, která o firmě nic neříkají (právní forma, spojky) – v názvu ani v nápisu se neberou v úvahu
const NOISE = new Set(['as', 'gmbh', 'ag', 'sa', 'sas', 'spa', 'srl', 'sro', 'spol', 'sp', 'oo', 'kft', 'zrt', 'nv', 'bv',
  'ab', 'oy', 'oyj', 'ltd', 'limited', 'co', 'kg', 'mbh', 'ges', 'eood', 'ad', 'doo', 'plc', 'inc', 'se', 'und', 'and', 'et']);
const squash = (s) => fold(s).split(' ').filter((w) => w.length > 1 && !NOISE.has(w)).join('');
/** Značka latinkou bez diakritiky, jak je v registru („ČDC“ → „CDC“). */
const markKey = (code) => fold(code).replace(/ /g, '').toUpperCase();

let marksRegister = null;
/** Registr značek: Map značka → { name, country, code } (načte se jednou, jako seznam držitelů). */
function loadMarks() {
  marksRegister ??= fetch(new URL('../data/znacky.json', import.meta.url))
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((d) => new Map(d.znacky.map(([mark, name, country, code]) => [mark, { name, country, code }])))
    .catch((e) => {
      marksRegister = null;
      throw e;
    });
  return marksRegister;
}

const MARKS_KEY = 'vykaz:znacky-drzitelu';
function learnedMarks() {
  try { return JSON.parse(localStorage.getItem(MARKS_KEY)) ?? {}; } catch { return {}; }
}
/** Značku z vozu („D-GATXD“), ke které vozmistr vybral držitele ze seznamu, si telefon zapamatuje. */
export function learnMark(mark, code) {
  if (!mark || !code) return;
  const all = learnedMarks();
  if (all[mark] === code) return;
  all[mark] = code;
  try { localStorage.setItem(MARKS_KEY, JSON.stringify(all)); } catch {}
}

/** Značky držitele v řádcích textu: [{ mark: 'CZ-ČDC', country: 'CZ', code: 'ČDC' }]. */
export function holderMarks(lines) {
  const out = [];
  for (const l of lines) {
    for (const m of l.text.matchAll(VKM)) {
      const mark = `${m[1]}-${m[2]}`;
      if (!out.some((x) => x.mark === mark)) out.push({ mark, country: m[1], code: m[2] });
    }
  }
  return out;
}

/**
 * Čtečka držitele: načte seznam a registr značek a vrátí funkci (lines) → { holder: { code, name } | null, mark, how }
 * | null; how = 'znacka' (zapamatovaná značka nebo registr značek), 'nazev' (název firmy v nápisu), null (jen značka).
 * Držitel z registru, který v seznamu Závad není, má code ''.
 */
export async function holderReader() {
  const [list, register] = await Promise.all([loadHolders(), loadMarks()]);
  const byCode = new Map(list.map((h) => [h.code, h]));
  // podpis názvu = slova bez právní formy dohromady; krátký podpis jen jako celé slovo nápisu
  const names = list.map((h) => ({ h, sig: squash(h.name) })).filter((x) => x.sig.length >= 5);
  const learned = learnedMarks();
  const pick = (h) => ({ code: h.code, name: h.name });

  return (lines) => {
    const marks = holderMarks(lines);
    for (const m of marks) {
      const code = learned[m.mark];
      if (code && byCode.has(code)) return { holder: pick(byCode.get(code)), mark: m.mark, how: 'znacka' };
    }
    for (const m of marks) {
      const r = register.get(markKey(m.code));
      if (r) return { holder: byCode.has(r.code) ? pick(byCode.get(r.code)) : { code: '', name: r.name }, mark: m.mark, how: 'znacka' };
    }
    let best = null;
    for (const l of lines) {
      const words = fold(l.text).split(' ');
      const text = squash(l.text);
      if (text.length < 5) continue;
      for (const n of names) {
        const ok = n.sig.length >= 7 ? text.includes(n.sig) : words.includes(n.sig);
        if (ok && (!best || n.sig.length > best.sig.length)) best = n;
      }
    }
    if (best) return { holder: pick(best.h), mark: marks[0]?.mark ?? null, how: 'nazev' };
    return marks.length ? { holder: null, mark: marks[0].mark, how: null } : null;
  };
}
