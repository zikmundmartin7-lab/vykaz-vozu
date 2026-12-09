// Držitelé vozů s kódem organizace (RICS / kód ERA, 4 znaky) pro pole „Držitel vozu“ a protokol o poškození.
// Seznam data/drzitele.json je z registru kódů organizací ERA (tools/drzitele.py, jen činnost Vehicle Keeper);
// je v paměti telefonu se zbytkem aplikace (sw.js), takže doplňování funguje i bez signálu.
// Převzato ze Závad vozů (js/holders.js, data/drzitele.json – obnovuje se tam, sem jen kopírovat). Výkaz vozů má
// navíc rozpoznání držitele z přečteného textu (holderReader níže), které Závady nemají.

let holders = null;

/** Seznam [{ code, name, short, address, email }] (načte se jednou). */
export function loadHolders() {
  holders ??= fetch(new URL('../data/drzitele.json', import.meta.url))
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((d) => d.map(([code, name, short, address, email]) => ({ code, name, short, address, email, key: fold(`${name} ${short}`) })))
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

// ───── Rozpoznání držitele z nápisů na voze (jen Výkaz vozů, verze 37) ─────
// Seznam ze Závad zná u držitele kód a zkratku z registru organizací, ne značku na voze (VKM, „CZ-ČDC“ u čísla
// vozu). Držitel se pozná podle:
//  1. značky na voze, kterou vozmistr už jednou přiřadil k držiteli ze seznamu (pamatuje se v telefonu, learnMark),
//  2. značky, která se shoduje se zkratkou v seznamu (ČDC = ČD Cargo, TWA, WASCO, LTB, VKSWU, BFL …; na fotkách
//     uživatele asi třetina značek – DB, GATXD, VTGCH, AAEC, RCW, ERSA zkratku v seznamu jinou nebo žádnou),
//  3. názvu firmy z nápisu s adresou držitele („BLG AutoRail GmbH“, „Chládek a Tintěra a.s.“).
// Značka, kterou nejde přiřadit, se jen ukáže (vozmistr držitele vybere ze seznamu a příště se značka pozná).

// Kód státu před značkou držitele (mezinárodní poznávací značky, TSI: „CZ-ČDC“, „D-DB“, „A-RCW“, „CH-WASCO“)
const VKM_COUNTRY = {
  A: 'Austria', B: 'Belgium', BG: 'Bulgaria', BIH: 'Bosnia', BY: 'Belarus', CH: 'Switzerland', CZ: 'Czechia', D: 'Germany',
  DK: 'Denmark', E: 'Spain', EST: 'Estonia', F: 'France', FIN: 'Finland', GB: 'United Kingdom', GR: 'Greece', H: 'Hungary',
  HR: 'Croatia', I: 'Italy', IRL: 'Ireland', L: 'Luxembourg', LT: 'Lithuania', LV: 'Latvia', MK: 'Macedonia', MNE: 'Montenegro',
  N: 'Norway', NL: 'Netherlands', P: 'Portugal', PL: 'Poland', RO: 'Romania', RUS: 'Russia', S: 'Sweden', SK: 'Slovakia',
  SLO: 'Slovenia', SRB: 'Serbia', TR: 'Turkey', UA: 'Ukraine',
};
// Značka = 2–5 písmen za kódem státu a pomlčkou; za ní nesmí pokračovat písmeno ani další pomlčka („KE-GP-A“ je brzda).
// Před kódem státu smí být číslice („80D-DB“ – kód státu z čísla vozu nalepený na značku).
const VKM = new RegExp(`(?:^|[^A-Za-zÀ-ž])(${Object.keys(VKM_COUNTRY).join('|')})\\s?-\\s?([A-ZÀ-Ž]{2,5})(?![A-Za-zÀ-ž-])`, 'g');

// Slova, která o firmě nic neříkají (právní forma, spojky) – v názvu ani v nápisu se neberou v úvahu
const NOISE = new Set(['as', 'gmbh', 'ag', 'sa', 'sas', 'spa', 'srl', 'sro', 'spol', 'sp', 'oo', 'kft', 'zrt', 'nv', 'bv',
  'ab', 'oy', 'oyj', 'ltd', 'limited', 'co', 'kg', 'mbh', 'ges', 'eood', 'ad', 'doo', 'plc', 'inc', 'se', 'und', 'and', 'et']);
const squash = (s) => fold(s).split(' ').filter((w) => w.length > 1 && !NOISE.has(w)).join('');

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
 * Čtečka držitele: načte seznam a vrátí funkci (lines) → { holder: { code, name } | null, mark, how } | null,
 * how = 'znacka' (značka v seznamu nebo zapamatovaná), 'nazev' (název firmy v nápisu), null (jen značka).
 */
export async function holderReader() {
  const list = await loadHolders();
  const byCode = new Map(list.map((h) => [h.code, h]));
  const byShort = new Map();
  for (const h of list) {
    const k = squash(h.short);
    if (k.length < 2) continue;
    if (!byShort.has(k)) byShort.set(k, []);
    byShort.get(k).push(h);
  }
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
      let hits = byShort.get(squash(m.code)) ?? [];
      // stejná zkratka u více firem (TWA = TRANSWAGGON GmbH i AB): rozhodne stát ze značky
      if (hits.length > 1) hits = hits.filter((h) => (h.address ?? '').endsWith(VKM_COUNTRY[m.country]));
      if (hits.length === 1) return { holder: pick(hits[0]), mark: m.mark, how: 'znacka' };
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
