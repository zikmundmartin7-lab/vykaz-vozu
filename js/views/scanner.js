// Skener čísla vozu: živý obraz z kamery, síť průběžně čte text v celé viditelné části obrazu. Číslo se přijme
// samo, když ho přečte dvakrát po sobě a sedí kontrolní číslice, kód státu i rozdělení do skupin; s pouhou platnou
// kontrolní číslicí se jen nabídne a nabídka zůstane, i když kamera z čísla odjede. Ke kontrole se ukáže
// výřez snímku s číslem nad přečteným číslem. Záloha: fotka fotoaparátem telefonu nebo ruční zadání.
// Bez rámečku (přání uživatele 9. 12., verze 37; Závady vozů od své verze 246): číslo bývá v jednom řádku i ve dvou
// až třech pod sebou a do rámečku (85 % šířky × 26 % výšky obrazu) se víceřádkové vešlo až z dálky. Řádky textu se
// hledají ve zmenšeném obrazu (1280 px), číslice se čtou z plného rozlišení kamery. Dvě různá jistá čísla v obraze
// (soused v soupravě) se samo nepřijme ani jedno, obě se nabídnou.
// Ze stejných snímků se čte i držitel vozu (značka u čísla nebo název firmy, js/holders.js) – jen Výkaz vozů.
// Kopie je v Závadách vozů (js/views/scanner.js) – změny čtení držet v obou (Závady držitele nečtou).

import { html, useEffect, useRef, useState } from '../../vendor/preact-htm.js';
import { loadOcr, readText } from '../ocr.js';
import { numberCandidates, formatNumber, indexWagons, isCompleteNumber, toJpeg } from '../model.js';
import { Icon, NumberInput, PhotoButton, WagonNumber, vibrate } from '../ui.js';
import { useCameraLight, LightButtons, BrightnessSlider, applyGain } from '../light.js';
import { holderReader } from '../holders.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// hlasování, čtení celého obrazu a výřez ke kontrole bere i krok čísla vozu v tréninku (trainer.js)
export const DECAY = 0.8;      // hlasy z předchozích snímků slábnou
export const ACCEPT = 3.2;     // „jisté“ číslo (2 body) ve dvou snímcích po sobě
export const MAYBE = 1.8;      // platná kontrolní číslice aspoň ve dvou snímcích → nabídnout
export const MAX_MAYBE = 4;    // nabídnutá čísla zůstávají k výběru, při dalších vypadne nejstarší
export const LIVE_SIDE = 1920; // viditelná část obrazu kamery v plném rozlišení (z něj se čtou nalezené řádky)
export const LIVE_DET = 1280;  // hledání řádků textu ve zmenšeném obrazu (rychlost)

// Viditelná část obrazu kamery (video je roztažené přes object-fit: cover, kraje jsou mimo obrazovku);
// area = jiný prvek na obrazovce, jehož plocha se má vyříznout (jinak celé video).
export function visibleRegion(video, area = video) {
  const vr = video.getBoundingClientRect();
  const g = area.getBoundingClientRect();
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const ox = (vr.width - vw * scale) / 2;
  const oy = (vr.height - vh * scale) / 2;
  const x = Math.max(0, (g.left - vr.left - ox) / scale);
  const y = Math.max(0, (g.top - vr.top - oy) / scale);
  return { x, y, w: Math.min(vw - x, g.width / scale), h: Math.min(vh - y, g.height / scale) };
}

export function grab(src, r, canvas, max = LIVE_SIDE) {
  const k = Math.min(1, max / Math.max(r.w, r.h));
  canvas.width = Math.round(r.w * k);
  canvas.height = Math.round(r.h * k);
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(src, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Dvě různá jistá čísla z různých řádků (bez rámečku bývá v obraze i soused v soupravě) – samo nepřijmout žádné. */
export function twoSure(cands) {
  const sure = cands.filter((c) => c.sure);
  return sure.some((a, i) => sure.slice(i + 1).some((b) => b.number !== a.number && !a.lines.some((l) => b.lines.includes(l))));
}

// Držitel ze snímků: nejčastěji poznaný (každý snímek jeden hlas), jinak aspoň značka z vozu.
export function holderVotes() {
  const votes = new Map();
  return {
    add(r) {
      if (!r) return;
      const k = r.holder ? `h${r.holder.code || r.holder.name}` : `m${r.mark}`;
      const v = votes.get(k) ?? { ...r, n: 0 };
      votes.set(k, { ...v, mark: v.mark ?? r.mark, n: v.n + (r.holder ? 1 : 0.5) });
    },
    best: () => [...votes.values()].sort((a, b) => Boolean(b.holder) - Boolean(a.holder) || b.n - a.n)[0] ?? null,
    clear: () => votes.clear(),
  };
}

/** Držitel pod přečteným číslem: název ze seznamu nebo z registru značek, nebo jen značka z vozu. */
export function HolderNote({ found }) {
  const h = found?.holder;
  if (!h) return null;
  return html`<p class="small muted holder-note">${h.holder
    ? html`Držitel: <b>${h.holder.name}</b>${h.mark ? ` (značka ${h.mark})` : ''}`
    : html`Značka držitele na voze: <b>${h.mark}</b> – v registru značek není, držitele vyberte v kartě vozu.`}</p>`;
}

// Výřez snímku kolem řádků, ze kterých se číslo složilo (ke kontrole), jako obrázek do panelu.
export function shot(canvas, lines, idx) {
  const boxes = (idx ?? []).map((i) => lines[i]).filter(Boolean);
  let r = { x: 0, y: 0, w: canvas.width, h: canvas.height };
  if (boxes.length) {
    const x0 = Math.min(...boxes.map((b) => b.x));
    const y0 = Math.min(...boxes.map((b) => b.y));
    const x1 = Math.max(...boxes.map((b) => b.x + b.w));
    const y1 = Math.max(...boxes.map((b) => b.y + b.h));
    const m = Math.max(...boxes.map((b) => b.h)) * 0.4;
    const x = Math.max(0, x0 - m);
    const y = Math.max(0, y0 - m);
    r = { x, y, w: Math.min(canvas.width, x1 + m) - x, h: Math.min(canvas.height, y1 + m) - y };
  }
  const k = Math.min(1, 900 / r.w, 360 / r.h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(r.w * k));
  c.height = Math.max(1, Math.round(r.h * k));
  c.getContext('2d').drawImage(canvas, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}

/**
 * onDone({ number, blob, holder }) – blob je fotka s číslem (uloží se pro pozdější trénink), holder = držitel ze snímků
 * ({ holder: { code, name } | null, mark, how } z js/holders.js) nebo null.
 * position(number) – pořadí vozu, pokud už ve výkazu je (jinak null).
 * known() – čísla známých vozů (paměť vozů): doplní začátek čísla, který se na voze nepřečte (přetřené „83“).
 */
export function Scanner({ onDone, onClose, position, known }) {
  const videoRef = useRef();
  const pausedRef = useRef(false);
  const knownRef = useRef(null);                // indexWagons(známé vozy)
  const holderRef = useRef(null);               // čtečka držitele (holderReader)
  const holders = useRef(null);                 // držitel ze snímků od otevření nebo od Znovu
  holders.current ??= holderVotes();
  const offeredRef = useRef([]);                // nabídnutá čísla { number, shot } v pořadí, jak přišla
  const [state, setState] = useState('start'); // start | scan | nocamera
  const [ready, setReady] = useState(false);
  const [reading, setReading] = useState('');
  const [found, setFound] = useState(null);     // { number, blob, shot }
  const [maybe, setMaybe] = useState([]);
  const [manual, setManual] = useState(null);   // rozepsané číslo při ručním zadání
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // známé vozy se načtou jednou při otevření (z paměti telefonu, bez čekání na signál)
  useEffect(() => {
    known?.().then((list) => { knownRef.current = indexWagons(list); }, () => {});
    holderReader().then((r) => { holderRef.current = r; }, () => {});
  }, []);
  const light = useCameraLight();
  const gainRef = useRef(1);
  gainRef.current = light.gain;
  pausedRef.current = Boolean(found || manual !== null || busy);

  const isOffered = (n) => offeredRef.current.some((m) => m.number === n);
  // Nabídka se jen doplňuje (pořadí zůstává, ať se tlačítko neposune pod prstem) – nezmizí, když kamera odjede.
  function offer(items) {
    const fresh = items.filter((m) => !isOffered(m.number));
    if (!fresh.length) return;
    offeredRef.current = [...offeredRef.current, ...fresh].slice(-MAX_MAYBE);
    setMaybe(offeredRef.current);
  }

  useEffect(() => {
    let stopped = false;
    let stream = null;
    const votes = new Map();
    (async () => {
      loadOcr().then(() => setReady(true), (e) => setError(`Rozpoznávání se nenačetlo: ${e.message}`));
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
      } catch {
        setState('nocamera');
        return;
      }
      if (stopped) return;
      const video = videoRef.current;
      video.srcObject = stream;
      await video.play().catch(() => {});
      light.attach(stream.getVideoTracks()[0]);
      setState('scan');
      await loadOcr().catch(() => {});
      const canvas = document.createElement('canvas');
      while (!stopped) {
        if (pausedRef.current || video.readyState < 2 || !video.videoWidth) {
          votes.clear();
          await sleep(150);
          continue;
        }
        applyGain(grab(video, visibleRegion(video), canvas), gainRef.current);
        const lines = await readText(canvas, { maxSide: LIVE_DET }).catch(() => []);
        if (stopped || pausedRef.current) continue;
        setReading(lines.filter((l) => /\d/.test(l.text)).map((l) => l.text).join('  ').slice(0, 40));
        holders.current.add(holderRef.current?.(lines));
        for (const [k, v] of votes) votes.set(k, { sure: v.sure * DECAY, valid: v.valid * DECAY });
        const cands = numberCandidates(lines, knownRef.current).filter((c) => c.valid).slice(0, 3);
        const two = twoSure(cands);
        for (const c of cands) {
          const v = votes.get(c.number) ?? { sure: 0, valid: 0 };
          votes.set(c.number, { sure: v.sure + (c.sure && !two ? 2 : 0), valid: v.valid + 1 });
        }
        // Samo se přijme jen „jisté“ číslo; s pouhou platnou kontrolní číslicí se jen nabídne k ťuknutí.
        const best = [...votes].sort((a, b) => b[1].sure - a[1].sure)[0];
        if (best && best[1].sure >= ACCEPT) {
          vibrate(80);
          const c = cands.find((x) => x.number === best[0]);
          const shown = shot(canvas, lines, c?.lines);
          setFound({ number: best[0], filled: c?.filled, blob: await toJpeg(canvas), shot: shown, holder: holders.current.best() });
        } else {
          // výřez ke kontrole jen jednou, když se číslo poprvé nabídne (převod na obrázek něco stojí)
          offer(cands.filter((c) => votes.get(c.number).valid >= MAYBE && !isOffered(c.number))
            .map((c) => ({ number: c.number, filled: c.filled, blob: null, shot: shot(canvas, lines, c.lines), holders: holders.current })));
        }
        await sleep(60);
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function fromPhoto(file) {
    setBusy(true);
    setError(null);
    try {
      const bmp = await createImageBitmap(file);
      const lines = await readText(bmp, { maxSide: 1600 });
      const cands = numberCandidates(lines, knownRef.current).filter((x) => x.valid);
      const blob = await toJpeg(bmp);
      const h = holderVotes();
      h.add(holderRef.current?.(lines));
      const holder = h.best();
      // Samo se přijme jen „jisté“ číslo jako u kamery. Jediné číslo s platnou kontrolní číslicí bývá náhoda
      // (složené z údajů tabulek: 429.0, 1500 kg, 11.19 m …), proto se jen nabídne.
      const sure = cands.find((x) => x.sure);
      if (sure) setFound({ number: sure.number, filled: sure.filled, blob, shot: shot(bmp, lines, sure.lines), holder });
      else {
        // fotka k nabídnutému číslu se uloží jako dřív u jediného čísla (číslo potvrdí ťuknutí)
        offer(cands.slice(0, 3).map((x) => ({ number: x.number, filled: x.filled, blob, shot: shot(bmp, lines, x.lines), holder })));
        setError(cands.length > 1 ? 'Na fotce je víc možných čísel – ťukněte na správné.'
          : cands.length ? 'Číslo se nepodařilo přečíst jistě – když souhlasí, ťukněte na něj.'
            : 'Číslo se z fotky nepodařilo přečíst. Vyfoťte ho zblízka, nebo ho zadejte ručně.');
      }
    } catch (e) {
      setError(`Fotku se nepodařilo přečíst: ${e.message}`);
    }
    setBusy(false);
  }

  const pos = found && position(found.number);
  const tip = !ready ? 'Načítám rozpoznávání…' : 'Namiřte kameru na číslo vozu, ať je vidět celé';
  // nabídnuté číslo z kamery: držitel ze snímků do chvíle ťuknutí
  const choose = (m) => setFound(m.holders ? { ...m, holders: undefined, holder: m.holders.best() } : m);
  const again = () => { holders.current.clear(); setFound(null); };

  // bez rámečku: přečtené číslo orámuje zeleně celý obraz
  return html`<div class="scanner">
    <div class=${`view ${found && state === 'scan' ? 'hit' : ''}`}>
      ${state === 'nocamera'
        ? html`<div class="msg">
            <p><b>Kamera není dostupná.</b></p>
            <p class="small">Povolte aplikaci přístup ke kameře, nebo číslo vyfoťte fotoaparátem či zadejte ručně.</p>
          </div>`
        : html`<video ref=${videoRef} playsinline muted autoplay style=${light.filter}></video>
            <div class="tip">${busy ? 'Čtu fotku…' : tip}</div>
            <div class="reading">${!found && reading}</div>`}
      <div class="top">
        <button class="iconbtn" onClick=${onClose} aria-label="Zavřít"><${Icon} name="close" /></button>
        <span class="spacer"></span>
        ${state === 'scan' && html`<${LightButtons} light=${light} />`}
      </div>
      <${BrightnessSlider} light=${light} wide />
    </div>

    <div class="panel">
      ${error && html`<div class="notice warn">${error}</div>`}
      ${found
        ? html`<div class="compare">
              ${found.shot && html`<img class="shot" src=${found.shot} alt="Výřez snímku s číslem" />`}
              <div class="found"><${WagonNumber} number=${found.number} /></div>
            </div>
            <p class="small muted" style="text-align:center">
              ${pos ? html`<b class="err">Vůz už ve výkazu je (${pos}. vůz).</b>`
                : found.shot ? 'Nahoře snímek, pod ním přečtené číslo – porovnejte je.' : 'Kontrolní číslice sedí. Zkontrolujte číslo s vozem.'}
            </p>
            <${HolderNote} found=${found} />
            ${found.filled && html`<p class="small muted" style="text-align:center"><b>Začátek čísla se na voze nepřečetl</b> – doplněný podle ${found.filled === 'vuz'
              ? 'vozu se stejným koncem čísla, který aplikace zná' : 'vozů stejné řady, které aplikace zná'}. Porovnejte ho s vozem.</p>`}
            <div class="row">
              <button class="btn" style="flex:1" onClick=${again}>Znovu</button>
              <button class="btn" style="flex:1" onClick=${() => { setManual(found.number); setFound(null); }}>Opravit</button>
              <button class="btn ok big" style="flex:2" onClick=${() => onDone(found)}>
                <${Icon} name="check" /> ${pos ? 'Otevřít' : 'Použít'}</button>
            </div>`
        : manual !== null
          ? html`<${NumberInput} value=${manual} onChange=${setManual} autoFocus />
              <div class="row">
                <button class="btn" style="flex:1" onClick=${() => setManual(null)}>Zpět ke kameře</button>
                <button class="btn primary" style="flex:1" disabled=${!isCompleteNumber(manual)}
                  onClick=${() => onDone({ number: manual, blob: null, holder: holders.current.best() })}>Použít</button>
              </div>`
          : html`${maybe.length > 0 && html`<p class="small muted" style="margin-top:0">Možná je to (ťukněte pro kontrolu):</p>
                <div class="chips" style="margin-bottom:.8rem">
                  ${maybe.map((m) => html`<button class="chip" onClick=${() => choose(m)}>${formatNumber(m.number)}</button>`)}
                </div>`}
              <div class="row">
                <button class="btn" style="flex:1" onClick=${() => setManual('')}>Zadat ručně</button>
                <${PhotoButton} class="btn" onPhoto=${fromPhoto} disabled=${busy}>
                  <${Icon} name="camera" /> Vyfotit</${PhotoButton}>
              </div>`}
    </div>
  </div>`;
}
