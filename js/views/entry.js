// Karta vozu ve výkazu: poloha přestavovačů (ťuknutím nebo z fotky), brzda, údaje z nápisů vozu,
// náklad a zásilka. Čísla v nadpisech (47., 52. …) odpovídají kolonkám formuláře výkazu vozidel.
// Každá fotka se uloží s polohou, kterou vozmistr nakonec potvrdil – z nich se pak učí síť.

import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.js';
import {
  SWITCHES, BRAKE_WEIGHTS, BRAKE_WEIGHTS_HALF, BLOCKS, WAGON_FIELDS, optionLabel, bwFor, wantedLoad, entryMassKg, trackClass, wagonWarnings,
  ridFromLines, wagonFromEntry, renumberEntry, formatNumber, fmt, num, uid, toJpeg, isCompleteNumber, handForceInfo, HOLDER_KEYS,
} from '../model.js';
import { holderByCode, holderReader, learnMark, loadHolders, searchHolders } from '../holders.js';
import { db } from '../db.js';
import { seriesInfo } from '../series.js';
import { readText } from '../ocr.js';
import { brakeModels, predictSwitch, SURE } from '../brake.js';
import { HAND_BRAKE, HAND_BRAKE_MEANING, parseRevision, formatRevision, maskDate, revisionStatus, formatDay } from '../fields.js';
import { Topbar, Icon, Seg, NumField, NumberInput, PhotoButton, BlobImg, toast, go } from '../ui.js';

const FIELD_NO = { axles: '47.', length_m: '48.', tare_kg: '50.', hand_bw_t: '', max_speed: '57.' };

// Popisek fotky pro trénink podle konečného stavu vozu.
function labelFor(kind, e) {
  if (kind === 'cislo') return e.number;
  if (kind === 'rid') return `${e.rid_icn}/${e.rid_un}`;
  if (kind === 'napis') {
    const { number, updated_at, ...w } = wagonFromEntry(e);
    for (const k of HOLDER_KEYS) delete w[k];   // držitel se z nápisů nečte (popisek fotek beze změny)
    return JSON.stringify(w);
  }
  return e[kind];
}

// Čísla z přečteného nápisu jako nabídka k vyplnění („22,5 t“, „14,02 m“, „19 000 kg“, „20,2 kN“).
function numbersFromLines(lines) {
  const out = [];
  const seen = new Set();
  for (const l of lines) {
    for (const m of l.text.matchAll(/(\d{1,3}(?:[ .]\d{3})+|\d+)(?:,(\d+)|\.(\d{1,2})(?!\d))?\s*(kg|kN|km\/h|t|m)?/gi)) {
      const unit = (m[4] ?? '').toLowerCase();
      const dec = m[2] ?? m[3];
      const v = Number(`${m[1].replace(/[ .]/g, '')}${dec ? `.${dec}` : ''}`);
      if (!Number.isFinite(v) || v === 0 || seen.has(`${v}${unit}`)) continue;
      seen.add(`${v}${unit}`);
      out.push({ v, unit, raw: m[0].trim() });
    }
  }
  // nejdřív hodnoty s jednotkou – ty bývají to podstatné
  return out.sort((a, b) => Boolean(b.unit) - Boolean(a.unit));
}

// Přestavovač prázdný/ložený: podle čeho se počítá brzdicí váha a zda poloha odpovídá dopravní hmotnosti (čl. 285, 288).
function loadHint(e) {
  const t = (v) => `${fmt(v)} t`;
  const kg = entryMassKg(e);
  const mass = kg === null ? '' : ` (dopravní hmotnost ${t(kg / 1000)})`;
  if (e.naklad === 'auto') {
    if (num(e.bw_max) !== null) {
      return html`<div class="hint">Samočinné brzdění podle nákladu: brzdicí váha = dopravní hmotnost, nejvýš <b>MAX ${t(e.bw_max)}</b> pro G i P${mass}.</div>`;
    }
    if (num(e.change_t) !== null) {
      return html`<div class="hint">Samočinný přestavovač: pod přestavnou hmotností ${t(e.change_t)} platí brzdicí váha prázdný, od ní ložený${mass}.</div>`;
    }
    return html`<div class="hint">Bez přestavné hmotnosti a MAX se počítá brzdicí váha ložený – doplňte je z nápisu na voze.</div>`;
  }
  const want = wantedLoad(e);
  const change = `${t(e.change_t)}${num(e.change2_t) !== null ? ` / ${t(e.change2_t)}` : ''}`;
  if (want && want !== e.naklad) {
    return html`<div class="hint err"><b>⚠ Přestavovač má být v poloze ${optionLabel('naklad', want)}</b> – dopravní hmotnost ${t(kg / 1000)}, přestavná hmotnost ${change}.</div>`;
  }
  if (want) return html`<div class="hint">Poloha odpovídá dopravní hmotnosti ${t(kg / 1000)} (přestavná hmotnost ${change}).</div>`;
  if (num(e.change_t) !== null) return html`<div class="hint">Přestavná hmotnost ${change} – po zadání nákladu aplikace zkontroluje polohu.</div>`;
  return null;
}

// Držitel vozu (verze 37): při psaní názvu se nabídnou držitelé ze seznamu (data/drzitele.json, převzatý ze Závad
// vozů, jako pole Držitel vozu u nové závady), výběr uloží i kód; přepsaný název kód smaže. Fotka (nápis s názvem
// firmy nebo značka u čísla) se jen přečte, neukládá se. Držitele vybraného ke značce z vozu, kterou seznam nezná
// („D-GATXD“), si telefon zapamatuje a skener ho příště pozná sám. Stejné pole má Trénink v kroku čísla vozu (verze 40,
// photo = false: držitel se tam čte z kamery spolu s číslem). Pod polem kontakt držitele ze seznamu (verze 42, contact).
export function HolderField({ e, update, photo = true, contact = true }) {
  const [typing, setTyping] = useState(false);
  const [matches, setMatches] = useState([]);
  const [busy, setBusy] = useState(false);
  const name = e.holder ?? '';
  // kontakt jen u držitele ze seznamu (s kódem); držitel jen z registru značek nebo napsaný kontakt nemá
  const [card, setCard] = useState(null);
  useEffect(() => {
    let live = true;
    if (!contact || !e.holder_code) { setCard(null); return undefined; }
    holderByCode(e.holder_code).then((h) => { if (live) setCard(h); }, () => {});
    return () => { live = false; };
  }, [e.holder_code, contact]);
  useEffect(() => {
    let live = true;
    if (!typing) { setMatches([]); return undefined; }
    searchHolders(name).then((m) => { if (live) setMatches(m); }, () => {});
    return () => { live = false; };
  }, [name, typing]);
  const shown = matches.filter((h) => !(h.name === name && h.code === e.holder_code));
  const notes = [e.holder_mark && html`Značka na voze: <b>${e.holder_mark}</b>`,
    // držitel z registru značek, který seznam nezná, má kód '' (napsaný název null)
    e.holder?.trim() && !e.holder_code && !shown.length
      && (e.holder_code === '' ? 'držitel podle registru značek, v seznamu držitelů není' : 'název není ze seznamu držitelů')].filter(Boolean);
  function pick(h) {
    update({ holder: h.name, holder_code: h.code });
    setTyping(false);
    learnMark(e.holder_mark, h.code);
  }
  async function fromPhoto(file) {
    setBusy(true);
    try {
      const [read, lines] = await Promise.all([holderReader(), createImageBitmap(file).then((bmp) => readText(bmp, { maxSide: 1600 }))]);
      const r = read(lines);
      if (r?.holder) {
        update({ holder: r.holder.name, holder_code: r.holder.code, ...(r.mark ? { holder_mark: r.mark } : {}) });
        setTyping(false);
        toast(`Držitel: ${r.holder.name}.`);
      } else if (r?.mark) {
        update({ holder_mark: r.mark });
        toast(`Značka ${r.mark} v registru značek není – napište název a vyberte držitele.`);
      } else toast('Držitele se z fotky nepodařilo poznat – napište název a vyberte ze seznamu.');
    } catch (err) {
      toast(`Fotku se nepodařilo přečíst: ${err.message}`);
    }
    setBusy(false);
  }
  return html`<div class="row" style="margin:.6rem 0 .3rem">
      <div class="field-title" style="flex:1;margin:0">Držitel vozu</div>
      ${photo && html`<${PhotoButton} class="btn small" onPhoto=${fromPhoto} disabled=${busy}>
        <${Icon} name="camera" size=${18} /> ${busy ? 'Čtu…' : 'Přečíst'}</${PhotoButton}>`}
    </div>
    <input class="input" maxlength="100" autocomplete="off" placeholder="Např. ČD Cargo, STRABAG Rail…" value=${name}
      onFocus=${() => loadHolders().catch(() => {})}
      onInput=${(ev) => { update({ holder: ev.target.value, holder_code: null }); setTyping(true); }} />
    ${shown.length > 0 && html`<div class="chips">${shown.map((h) => html`
      <button type="button" class="chip" onClick=${() => pick(h)}>${h.name}</button>`)}</div>`}
    ${notes.length > 0 && html`<div class="hint">${notes.map((x, i) => html`${i ? ' · ' : ''}${x}`)}</div>`}
    ${card && !shown.length && html`<${HolderContact} h=${card} />`}`;
}

// Kontakt držitele ze seznamu (registr kódů organizací ERA): adresa, telefon (ťuknutím volat) a e-mail (napsat).
// Víc čísel v jednom údaji („+49… / +49…“, „… oder …“) jde volat každé zvlášť.
function HolderContact({ h }) {
  const phones = (h.phone ?? '').split(/\s*[,;]\s*|\s+\/\s+|\s+(?:oder|or|nebo)\s+/).filter(Boolean);
  const tel = (p) => `tel:${p.replace(/\(0\)/g, '').replace(/[^\d+]/g, '').replace(/^\++/, '+')}`;
  if (!h.address && !phones.length && !h.email) return null;
  return html`<div class="holder-contact">
      ${h.address && html`<div>${h.address}</div>`}
      ${(phones.length > 0 || h.email) && html`<div>
        ${phones.map((p, i) => html`${i ? ', ' : ''}<a href=${tel(p)}>${p}</a>`)}
        ${phones.length > 0 && h.email && ' · '}
        ${h.email && html`<a href=${`mailto:${h.email}`}>${h.email}</a>`}</div>`}
      <div class="small muted">Kontakt ze seznamu držitelů (registr organizací ERA, kód ${h.code})</div>
    </div>`;
}

// Převod hodnoty z nápisu na jednotku pole (t ↔ kg).
function convert(n, unit) {
  if (unit === 'kg' && n.unit === 't') return Math.round(n.v * 1000);
  if (unit === 't' && n.unit === 'kg') return n.v / 1000;
  return n.v;
}

export function EntryView({ report, entryId, save }) {
  const index = report.entries.findIndex((x) => x.id === entryId);
  const [e, setE] = useState(report.entries[index]);
  const [photos, setPhotos] = useState([]);
  const [models, setModels] = useState({});
  const [pred, setPred] = useState({});
  const [busy, setBusy] = useState(null);
  const [lines, setLines] = useState(null);
  const [focus, setFocus] = useState(null);
  const [editNumber, setEditNumber] = useState(null);   // rozepsané opravené číslo; null = neopravuje se
  const [forceMode, setForceMode] = useState(null);     // zvolený druh nápisu zajišťovací síly, dokud nic nevyplněno
  const latest = useRef({});
  latest.current = { report, photos, save };
  const pending = useRef(null);

  // Uložení: výkaz, popisky fotek pro trénink a údaje vozu pro příště.
  async function commit() {
    const entry = pending.current;
    if (!entry) return;
    pending.current = null;
    const { report: r, photos: ph, save: sv } = latest.current;
    await sv({ ...r, entries: r.entries.map((x) => (x.id === entry.id ? entry : x)) });
    for (const s of ph) {
      const label = labelFor(s.kind, entry);
      if (s.label === label && s.wagon === entry.number) continue;
      await db.updateSample({ ...s, label, wagon: entry.number });
      Object.assign(s, { label, wagon: entry.number });   // i kopie v paměti, ať se příště neukládá znovu
    }
    if (isCompleteNumber(entry.number)) await db.saveWagon(wagonFromEntry(entry));
  }

  useEffect(() => {
    brakeModels().then(setModels);
    Promise.all((e?.samples ?? []).map((id) => db.sample(id))).then((list) => setPhotos(list.filter((x) => x && !x.deleted_at)));
    return () => { commit(); };   // odchod z obrazovky uloží i rozepsanou změnu
  }, []);

  // Automatické ukládání chvíli po poslední změně.
  const changed = useRef(false);
  useEffect(() => {
    if (!changed.current) { changed.current = true; return undefined; }
    pending.current = e;
    const t = setTimeout(commit, 300);
    return () => clearTimeout(t);
  }, [e]);

  if (!e) return html`<${Topbar} title="Vůz" back=${`#/vykaz/${report.id}`} /><main><p>Vůz ve výkazu není.</p></main>`;

  const update = (patch) => setE((prev) => ({ ...prev, ...patch }));
  const setBw = (key, v) => setE((prev) => ({ ...prev, bw: { ...prev.bw, [key]: v } }));

  async function addPhoto(kind, file) {
    setBusy(kind);
    try {
      const bmp = await createImageBitmap(file);
      const blob = await toJpeg(bmp, 1024);
      const label = e[kind];
      let predicted = null;
      let patch = {};
      if (SWITCHES[kind]) {
        // síť polohu jen navrhne (predHint), zapíše ji až vozmistr ťuknutím
        const p = await predictSwitch(kind, bmp).catch(() => null);
        if (p) {
          predicted = { label: p.label, prob: p.prob };
          setPred((x) => ({ ...x, [kind]: p }));
        }
      } else if (kind === 'napis') {
        setLines(await readText(bmp, { maxSide: 1600 }));
      } else if (kind === 'rid') {
        const rid = ridFromLines(await readText(bmp, { maxSide: 1280 }));
        if (rid.un || rid.icn) patch = { rid_un: rid.un, rid_icn: rid.icn };
        toast(rid.un || rid.icn ? 'Tabulka přečtena – zkontrolujte čísla.' : 'Čísla z tabulky se nepodařilo přečíst.');
      }
      const s = { id: uid(), kind, label, blob, wagon: e.number, created_at: new Date().toISOString(), predicted };
      await db.addSample(s);
      setPhotos((x) => [...x, s]);
      setE((prev) => ({ ...prev, ...patch, samples: [...prev.samples, s.id] }));
      if (SWITCHES[kind] && !predicted) toast('Fotka uložena pro trénink sítě – polohu zvolte ťuknutím.');
      else if (SWITCHES[kind] && predicted.prob < SURE) toast('Síť si polohou není jistá – zvolte ji ťuknutím.');
    } catch (err) {
      toast(`Fotku se nepodařilo zpracovat: ${err.message}`);
    }
    setBusy(null);
  }

  async function removePhoto(s) {
    await db.trashSample(s);
    setPhotos((x) => x.filter((p) => p.id !== s.id));
    setE((prev) => ({ ...prev, samples: prev.samples.filter((id) => id !== s.id) }));
  }

  function move(delta) {
    const entries = [...report.entries];
    const to = index + delta;
    if (to < 0 || to >= entries.length) return;
    [entries[index], entries[to]] = [entries[to], { ...e }];
    save({ ...report, entries });
    toast(`Vůz je teď ${to + 1}. v pořadí.`);
  }

  async function remove() {
    if (!confirm(`Odebrat vůz ${formatNumber(e.number)} z výkazu?`)) return;
    pending.current = null;
    await save({ ...report, entries: report.entries.filter((x) => x.id !== e.id) });
    go(`#/vykaz/${report.id}`, true);
  }

  // Opravené číslo platí až celé (Hotovo): řada, nápravy a rychlost podle nového čísla, chybějící údaje z paměti vozu.
  async function applyNumber(n) {
    if (n === e.number) return setEditNumber(null);
    const other = report.entries.findIndex((x) => x.number === n && x.id !== e.id);
    if (other >= 0) return toast(`Vůz ${formatNumber(n)} už ve výkazu je (${other + 1}. vůz).`);
    const [oldInfo, info, wagon] = await Promise.all([seriesInfo(e.number), seriesInfo(n), db.wagon(n)]);
    setE((prev) => renumberEntry(prev, n, wagon, oldInfo, info));
    setEditNumber(null);
    toast(info ? `Řada ${info.series} podle opraveného čísla.` : 'Číslo opraveno.');
  }

  function fillFrom(n) {
    if (!focus) return toast('Nejdřív ťukněte do pole, kam hodnotu dát.');
    const v = convert(n, focus.unit);
    if (focus.key.startsWith('bw.')) setBw(focus.key.slice(3), v);
    else update({ [focus.key]: v });
    toast(`Vyplněno ${fmt(v, 3)}${focus.unit ? ` ${focus.unit}` : ''}.`);
  }

  // Revize: roky (1. rámeček), datum (poslední rámeček), prodloužení v měsících („+3 M“) a platnost
  function revisionFields() {
    const r = parseRevision(e.revision);
    const st = revisionStatus(r);
    const set = (k, v) => update({ revision: formatRevision({ ...r, [k]: k === 'date' ? v.trim() : Number(v) || (k === 'ext' ? 0 : null) }) });
    return html`<div class="field-title">Revize</div>
      <div class="grid3">
        <label class="field"><span>Roky</span>
          <input class="input" inputmode="numeric" value=${r.years ?? ''} onInput=${(ev) => set('years', ev.target.value)} /></label>
        <label class="field"><span>Datum</span>
          <input class="input" inputmode="decimal" placeholder="13.03.24" value=${r.date}
            onInput=${(ev) => set('date', maskDate(ev.target.value, ev.inputType?.startsWith('delete')))} /></label>
        <label class="field"><span>+ měsíců</span>
          <input class="input" inputmode="numeric" value=${r.ext || ''} onInput=${(ev) => set('ext', ev.target.value)} /></label>
      </div>
      ${st.until && html`<p class=${`hint ${st.expired ? 'err' : ''}`} style="margin-top:-.4rem">
        ${st.expired ? html`<b>⚠ Revize je prošlá – platila do ${formatDay(st.until)}.</b>` : `Platí do ${formatDay(st.until)}${st.soon ? ' – brzy vyprší' : ''}.`}</p>`}`;
  }

  // 53. Zajišťovací síla: jeden údaj, nebo Min / Max a n/N (čl. 562); do výkazu se počítá podle čl. 427
  function forceFields() {
    const minmax = (forceMode ?? (e.hand_force_min_kn != null || e.hand_force_max_kn != null ? 'min' : 'single')) === 'min';
    const mode = (v) => {
      setForceMode(v);
      if (v === 'min' && !minmax) update({ hand_force_min_kn: e.hand_force_kn ?? null, hand_force_kn: null });
      if (v === 'single' && minmax) update({ hand_force_kn: e.hand_force_min_kn ?? null, hand_force_min_kn: null, hand_force_max_kn: null });
    };
    const box = (key, label, unit = 'kN') => html`<${NumField} label=${label} unit=${unit} value=${e[key]} bad=${bad.has(key)}
      onFocus=${() => setFocus({ key, unit })} onChange=${(v) => update({ [key]: v })} />`;
    const info = handForceInfo(e);
    const axles = num(e.axles);
    return html`<div class="field-title">53. Zajišťovací síla</div>
      <${Seg} value=${minmax ? 'min' : 'single'} options=${[['single', 'Jeden údaj'], ['min', 'Min / Max']]} onChange=${mode} />
      <div class="grid2" style="margin-top:.4rem">
        ${minmax ? html`${box('hand_force_min_kn', 'Min')}${box('hand_force_max_kn', 'Max')}` : box('hand_force_kn', 'Zajišťovací síla')}
        ${box('hand_n', 'n – náprav s ruční brzdou', '')}
        ${box('hand_N', `N – náprav vozu${e.hand_N == null && axles !== null ? ` (${fmt(axles)})` : ''}`, '')}
      </div>
      ${warnList((k) => ['hand_force_kn', 'hand_force_min_kn', 'hand_force_max_kn', 'hand_n'].includes(k))}
      <div class="hint">${info.value === null ? 'Z nápisu: jeden údaj „20,2 kN“, nebo „Min … kN (Max … kN)“ a drobně n/N.'
        : html`Do výkazu: <b>${fmt(info.value)} kN</b> – ${info.why}${e.rucni === 'nema' || !e.hand_checked ? ' (zapíše se jen u ověřené ruční brzdy)' : ''}.`}</div>`;
  }

  const massKg = entryMassKg(e);
  const half =e.naklad === 'polo' || e.bw?.P_polo != null || e.bw?.G_polo != null || e.change2_t != null;
  const tc = trackClass(e);
  // neobvyklé hodnoty (překlep, t místo kg): červené pole a pod skupinou polí vysvětlení
  const warns = wagonWarnings(e);
  const bad = new Set(warns.map((w) => w.key));
  const warnList = (test) => warns.filter((w) => test(w.key)).map((w) => html`<div class="hint err">⚠ ${w.text}.</div>`);
  const thumbs = (kind) => photos.filter((s) => s.kind === kind);
  const thumbRow = (kind) => thumbs(kind).length > 0 && html`<div class="thumbs">
    ${thumbs(kind).map((s) => html`<button class="linkbtn" style="padding:0" title="Smazat fotku"
      onClick=${() => confirm('Přesunout tuto fotku do koše?') && removePhoto(s)}><${BlobImg} blob=${s.blob} /></button>`)}
  </div>`;
  const photoBtn = (kind, label, icon = 'camera') => html`<${PhotoButton} class="btn small"
    onPhoto=${(f) => addPhoto(kind, f)} disabled=${busy === kind}>
    <${Icon} name=${icon} size=${18} /> ${busy === kind ? 'Čtu…' : label}</${PhotoButton}>`;
  // Poloha ze sítě: jistou nabídne k potvrzení ťuknutím, nejistou jen ukáže.
  const predHint = (kind) => {
    const p = pred[kind];
    const name = optionLabel(kind, p.label);
    const pct = Math.round(p.prob * 100);
    const what = html`<b>${name}</b> (${pct} %)`;
    return html`<div class="hint"><${Icon} name="brain" size=${14} /> ${
      !p.sure ? html`Síť si není jistá (<b>${name}</b> ${pct} %) – zvolte polohu ťuknutím.`
      : p.label === e[kind] ? html`Síť z fotky: ${what} – souhlasí.`
      : html`Síť z fotky: ${what} <button class="linkbtn" onClick=${() => update({ [kind]: p.label })}>Zvolit ${name}</button>`}</div>`;
  };

  return html`
    <${Topbar} title=${`${index + 1}. vůz`} back=${`#/vykaz/${report.id}`} />
    <main>
      <div class="card">
        ${editNumber !== null
          ? html`<${NumberInput} value=${editNumber} onChange=${setEditNumber} autoFocus />
              <div class="row">
                <button class="btn small" onClick=${() => setEditNumber(null)}>Zrušit</button>
                <button class="btn small primary" disabled=${!isCompleteNumber(editNumber)} onClick=${() => applyNumber(editNumber)}>Hotovo</button>
              </div>`
          : html`<div class="row">
              <div><div style="font-size:1.35rem;font-weight:700"><span class="number">${formatNumber(e.number)}</span></div>
                ${e.series && html`<div class="small muted">Řada ${e.series} (podle čísla)</div>`}</div>
              <span class="spacer"></span>
              <button class="linkbtn" onClick=${() => setEditNumber(e.number)}>Opravit</button>
            </div>`}
        <${HolderField} e=${e} update=${update} />
      </div>

      ${Object.entries(SWITCHES).map(([kind, sw]) => html`<div class="card">
        <div class="row" style="margin-bottom:.5rem">
          <h2 style="margin:0;flex:1">${sw.title}</h2>
          ${photoBtn(kind, 'Fotka')}
        </div>
        <${Seg} value=${e[kind]} options=${sw.options} onChange=${(v) => update({ [kind]: v })}
          bad=${kind === 'kohout' ? ['vypnuta'] : kind === 'rucni' ? ['zabrzdena'] : []} />
        ${pred[kind] && predHint(kind)}
        ${!models[kind] && thumbs(kind).length > 0 && html`<div class="hint">Síť pro tento přestavovač se teprve učí – fotky se ukládají s polohou, kterou zvolíte.</div>`}
        ${kind === 'naklad' && loadHint(e)}
        ${kind === 'kohout' && e.kohout === 'vypnuta' && html`<div class="hint">Brzdicí váha se ve výkazu proškrtne.</div>`}
        ${kind === 'rucni' && e.rucni !== 'nema' && html`<label class="check">
          <input type="checkbox" checked=${e.hand_checked} onChange=${(ev) => update({ hand_checked: ev.target.checked })} />
          Činnost ruční brzdy ověřena (zapíše se zajišťovací síla, kolonka 53)</label>`}
        ${thumbRow(kind)}
      </div>`)}

      <div class="card">
        <div class="row" style="margin-bottom:.6rem">
          <h2 style="margin:0;flex:1">Údaje z nápisů vozu</h2>
          ${photoBtn('napis', 'Přečíst nápis', 'text')}
        </div>
        ${lines && html`<div class="notice info">
          ${lines.length === 0 ? 'Na fotce se nepodařilo nic přečíst.' : html`
            Ťukněte do pole a pak na hodnotu z nápisu:
            <div class="chips" style="margin-top:.4rem">
              ${numbersFromLines(lines).map((n) => html`<button class="chip" onClick=${() => fillFrom(n)}>${n.raw}</button>`)}
            </div>
            <details class="small" style="margin-top:.4rem"><summary>Celý přečtený text</summary>
              ${lines.map((l) => html`<div>${l.text}</div>`)}</details>`}
        </div>`}
        <div class="grid2">
          ${WAGON_FIELDS.filter(([key]) => key !== 'hand_force_kn').map(([key, label, unit]) => html`<${NumField} label=${`${FIELD_NO[key]} ${label}`.trim()} unit=${unit} value=${e[key]}
            bad=${bad.has(key)} onFocus=${() => setFocus({ key, unit })} onChange=${(v) => update({ [key]: v })} />`)}
        </div>
        ${warnList((k) => k !== 'hand_force_kn' && WAGON_FIELDS.some(([f]) => f === k))}
        ${forceFields()}
        ${revisionFields()}
        ${e.series_note && html`<p class="hint err">${e.series_note}</p>`}
        <div class="field-title">Rámeček u síly zajišťovací brzdy (pod vlastní hmotností)</div>
        <${Seg} value=${e.hand_brake} options=${HAND_BRAKE} bad=${['cerveny']}
          onChange=${(v) => update({ hand_brake: v, ...(v === 'nema' ? { rucni: 'nema' } : e.rucni === 'nema' ? { rucni: 'odbrzdena' } : {}) })} />
        <div class="hint">${e.hand_brake ? html`→ <b>${HAND_BRAKE_MEANING[e.hand_brake]}</b>` : 'červený = pořádací brzda ze země · jiná barva (černá, bílá…) = ruční brzda z plošiny'}</div>
        <div class="field-title">51. Druh brzdových špalíků</div>
        <${Seg} value=${e.blocks} options=${BLOCKS.map(([v, l]) => [v, l])} onChange=${(v) => update({ blocks: e.blocks === v ? null : v })} />
        <div class="hint">${BLOCKS.find(([v]) => v === e.blocks)?.[2] ?? 'K, L, LL nekovové špalíky · D kotoučová brzda · F litinové špalíky'}</div>
        <div class="field-title">52. Brzdicí váhy z nápisu (t)</div>
        <div class="grid2">
          ${[...BRAKE_WEIGHTS, ...(half ? BRAKE_WEIGHTS_HALF : [])].map(([key, label]) => html`<${NumField} label=${label} unit="t" value=${e.bw?.[key]}
            bad=${bad.has(`bw.${key}`)} onFocus=${() => setFocus({ key: `bw.${key}`, unit: 't' })} onChange=${(v) => setBw(key, v)} />`)}
          ${[['change_t', half ? 'Přestavná prázdný → ½' : 'Přestavná hmotnost'], ...(half ? [['change2_t', 'Přestavná ½ → ložený']] : []),
            ['bw_max', 'MAX (samočinný)']].map(([key, label]) => html`<${NumField} label=${label} unit="t" value=${e[key]}
            bad=${bad.has(key)} onFocus=${() => setFocus({ key, unit: 't' })} onChange=${(v) => update({ [key]: v })} />`)}
        </div>
        ${warnList((k) => k.startsWith('bw.') || ['change_t', 'change2_t', 'bw_max'].includes(k))}
        ${thumbRow('napis')}
        <p class="hint">Údaje vozu se zapamatují podle čísla a příště se vyplní samy.</p>
      </div>

      <div class="card">
        <div class="row" style="margin-bottom:.6rem">
          <h2 style="margin:0;flex:1">Náklad a zásilka</h2>
          ${photoBtn('rid', 'Tabulka RID')}
        </div>
        <${NumField} label="49. Hmotnost nákladu" unit="kg" value=${e.cargo_kg} bad=${bad.has('cargo_kg')}
          onFocus=${() => setFocus({ key: 'cargo_kg', unit: 'kg' })} onChange=${(v) => update({ cargo_kg: v })} />
        ${warnList((k) => k === 'cargo_kg')}
        <label class="field"><span>56. Stanice určení</span>
          <input class="input" value=${e.destination} onInput=${(ev) => update({ destination: ev.target.value })} /></label>
        <div class="grid2">
          <label class="field"><span>54. RID – UN číslo</span>
            <input class="input" inputmode="numeric" value=${e.rid_un} onInput=${(ev) => update({ rid_un: ev.target.value.trim() })} /></label>
          <label class="field"><span>54. RID – IČN</span>
            <input class="input" value=${e.rid_icn} onInput=${(ev) => update({ rid_icn: ev.target.value.trim().toUpperCase() })} /></label>
        </div>
        <label class="check">
          <input type="checkbox" checked=${e.exceptional} onChange=${(ev) => update({ exceptional: ev.target.checked })} />
          55. Mimořádná zásilka</label>
        ${thumbRow('rid')}
      </div>

      <div class="card">
        <div class="stats">
          <div class="stat"><b>${massKg === null ? '?' : fmt(massKg / 1000)}</b><span>hmotnost (t)</span></div>
          <div class="stat"><b>${bwFor(e, 'P') ?? '–'} / ${bwFor(e, 'G') ?? '–'}</b><span>brzdicí váha P / G (t)</span></div>
          <div class="stat"><b>${tc ?? '?'}</b><span>traťová třída</span></div>
        </div>
        ${e.kohout !== 'vypnuta' && bwFor(e, e.rezim) === null
          && html`<p class="hint err">${e.naklad === 'auto' && num(e.bw_max) !== null ? 'Brzdicí váha se spočítá z dopravní hmotnosti – chybí hmotnost vozu.'
            : `Chybí brzdicí váha pro ${e.rezim} ${optionLabel('naklad', e.naklad).toLowerCase()}.`}</p>`}
        <div class="field-title">58. Traťová třída</div>
        <${Seg} value=${e.track_class ?? 'auto'} options=${[['auto', 'Spočítat'], ['A', 'A'], ['B', 'B'], ['C', 'C'], ['D', 'D']]}
          onChange=${(v) => update({ track_class: v === 'auto' ? null : v })} />
        <div class="hint">Spočítá se z hmotnosti na nápravu: A do 16 t, B do 18 t, C do 20 t, D do 22,5 t.</div>
        <label class="field" style="margin-top:.8rem"><span>59. Poznámky</span>
          <input class="input" value=${e.note} onInput=${(ev) => update({ note: ev.target.value })} /></label>
        <div class="row">
          <button class="btn small" disabled=${index === 0} onClick=${() => move(-1)}><${Icon} name="up" size=${18} /> Výš</button>
          <button class="btn small" disabled=${index === report.entries.length - 1} onClick=${() => move(1)}><${Icon} name="down" size=${18} /> Níž</button>
          <span class="spacer"></span>
          <button class="btn small danger" onClick=${remove}><${Icon} name="trash" size=${18} /> Odebrat</button>
        </div>
      </div>
    </main>
    <div class="bottombar">
      <a class="btn" href=${`#/vykaz/${report.id}`}>Hotovo</a>
      <a class="btn primary" href=${`#/vykaz/${report.id}/skenovat`}><${Icon} name="camera" /> Další vůz</a>
    </div>`;
}
