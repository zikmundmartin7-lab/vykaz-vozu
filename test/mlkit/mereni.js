// Srovnání dnešní čtečky (PaddleOCR v ONNX Runtime, js/ocr.js) a vestavěné čtečky Googlu (ML Kit Text
// Recognition v2 – mlkit.json ze zkušební aplikace test/mlkit/aplikace v emulátoru) na stejných snímcích
// a se stejnými pravidly (numberCandidates z js/model.js). Postup v POPIS.md.
// Verdikty jako test/vse.js: Vyfotit = celá fotka (detekce 1600 px), celý obraz = napodobený obraz telefonu
// 1056 × 1920 (detekce LIVE_DET), bez paměti vozů.
import { loadOcr, readText, sortLines } from '../../js/ocr.js';
import { numberCandidates } from '../../js/model.js';
import { twoSure, LIVE_DET } from '../../js/views/scanner.js';

const DATA = '../img/_mlkit';
const SETS = [['wa', 'cisla_wa'], ['1103', 'cisla_1103'], ['archiv', 'cisla_archiv']];
const MODES = { fotka: 1600, obraz: LIVE_DET };
// onnx = dnešní čtečka, mlR = ML Kit po řádcích, mlS = ML Kit po slovech
const ENGINES = ['onnx', 'mlR', 'mlS'];

function offer(list, label) {
  const i = list.findIndex((x) => x.number === label);
  if (i >= 0) return `nabídka ${i + 1}. z ${list.length}`;
  return list.length ? `cizí ${list.map((x) => x.number).join(', ')}` : 'nic';
}
function photoVerdict(cands, label) {
  const valid = cands.filter((x) => x.valid);
  const sure = valid.find((x) => x.sure);
  if (sure) return sure.number === label ? 'ok' : `ŠPATNĚ ${sure.number}`;
  return offer(valid.slice(0, 3), label);
}
function liveVerdict(cands, label) {
  const top = cands.filter((x) => x.valid).slice(0, 3);
  const sure = !twoSure(top) && top.find((x) => x.sure);
  if (sure) return sure.number === label ? 'ok' : `ŠPATNĚ ${sure.number}`;
  return offer(top, label);
}
const kind = (v) => (v === 'ok' ? 'ok' : v.startsWith('nabídka') ? 'nabidka' : v.startsWith('ŠPATNĚ') ? 'spatne' : 'nic');

// řádky (nebo slova) ML Kit → tvar readText ({ text, conf, x, y, w, h, angle?, th? });
// sklon z rohů jako ocr.js u protáhlých oblastí (do 30°, th až od 2°)
function fromMlkit(parts) {
  return parts.filter((p) => p.text && p.box.length === 4).map((p) => {
    const [x, y, w, h] = p.box;
    const l = { text: p.text, conf: p.conf, x, y, w, h };
    if (p.pts?.length === 4) {
      const [p0, p1, , p3] = p.pts;
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const th = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
      const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
      if (len > th * 3 && Math.abs(ang) <= Math.PI / 6) {
        l.angle = ang;
        if (Math.abs(ang) >= Math.PI / 90) l.th = th;
      }
    }
    return l;
  });
}

async function canvasOf(name) {
  const bmp = await createImageBitmap(await (await fetch(`${DATA}/vstup/${name}`)).blob());
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close();
  return c;
}

const samplesOf = (dir) => fetch(`../img/${dir}/samples.json`).then((r) => r.json());

// 1. krok: dnešní čtečka přečte všechny snímky (window.__onnx[name] = { lines, ms }; v prohlížeči na Macu ~10 min)
export async function runOnnx(onProgress = () => {}) {
  await loadOcr();
  window.__onnx ??= {};
  for (const [p, dir] of SETS) {
    for (const s of await samplesOf(dir)) {
      for (const [mode, maxSide] of Object.entries(MODES)) {
        const name = `${p}__${mode}__${s.img}`;
        if (window.__onnx[name]) continue;
        const c = await canvasOf(name);
        const t0 = performance.now();
        const lines = await readText(c, { maxSide });
        window.__onnx[name] = { lines, ms: Math.round(performance.now() - t0) };
        onProgress(Object.keys(window.__onnx).length);
      }
    }
  }
}

// 2. krok: verdikty obou čteček stejnými pravidly → window.__rows (po snímcích) a souhrn
export async function run() {
  const ml = await fetch(`${DATA}/mlkit.json`, { cache: 'no-store' }).then((r) => r.json());
  const mlBy = new Map(ml.map((o) => [o.name, o]));
  const rows = [];
  for (const [p, dir] of SETS) {
    for (const s of await samplesOf(dir)) {
      const row = { set: p, img: s.img, label: s.label };
      for (const mode of Object.keys(MODES)) {
        const name = `${p}__${mode}__${s.img}`;
        const verdict = mode === 'fotka' ? photoVerdict : liveVerdict;
        const o = window.__onnx?.[name];
        if (o) {
          row[`onnx_${mode}_ms`] = o.ms;
          row[`onnx_${mode}`] = verdict(numberCandidates(o.lines.map((l) => ({ ...l }))), s.label);
          row[`onnx_${mode}_txt`] = o.lines.map((l) => l.text).join(' / ');
        }
        const m = mlBy.get(name);
        if (!m) continue;
        row[`ml_${mode}_ms`] = m.ms;
        row[`mlR_${mode}`] = verdict(numberCandidates(sortLines(fromMlkit(m.lines))), s.label);
        row[`mlS_${mode}`] = verdict(numberCandidates(sortLines(fromMlkit(m.lines.flatMap((l) => l.els)))), s.label);
        row[`ml_${mode}_txt`] = m.lines.map((l) => l.text).join(' / ');
      }
      rows.push(row);
    }
  }
  window.__rows = rows;
  return summary(rows);
}

export function summary(rows) {
  const groups = { '40 (wa+1103)': (r) => r.set !== 'archiv', 'archiv 73': (r) => r.set === 'archiv', 'vše 113': () => true };
  const out = {};
  for (const [g, f] of Object.entries(groups)) {
    for (const mode of Object.keys(MODES)) {
      for (const e of ENGINES) {
        const c = { ok: 0, nabidka: 0, spatne: 0, nic: 0 };
        for (const r of rows.filter(f)) if (r[`${e}_${mode}`]) c[kind(r[`${e}_${mode}`])]++;
        out[`${g} · ${mode} · ${e}`] = `${c.ok} ok, ${c.nabidka} nabídka, ${c.spatne} špatně, ${c.nic} nic`;
      }
    }
  }
  const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  for (const mode of Object.keys(MODES)) {
    out[`čas medián ${mode}`] = `onnx ${med(rows.map((r) => r[`onnx_${mode}_ms`]))} ms (tento prohlížeč), ML Kit ${med(rows.map((r) => r[`ml_${mode}_ms`]))} ms (kde běžela zkušební aplikace)`;
  }
  return out;
}

// Rychlost dnešní čtečky na stejném stroji jako ML Kit (stránka otevřená v Chromu emulátoru):
// cas(['1103__obraz__1.jpg', …]) → window.__cas = [ms, …]; první snímek se přečte navíc na zahřátí
export async function cas(names, maxSide = LIVE_DET) {
  await loadOcr();
  await readText(await canvasOf(names[0]), { maxSide });
  window.__cas = [];
  for (const n of names) {
    const c = await canvasOf(n);
    const t0 = performance.now();
    await readText(c, { maxSide });
    window.__cas.push(Math.round(performance.now() - t0));
  }
  return window.__cas;
}
