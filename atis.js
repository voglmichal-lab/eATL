/* eTechLog – ATIS and ATC clearance entered with the eTechLog keypad instead of the iPad keyboard.
   Every field is stored in the OFP twice: the readable line under its old key (atisDep, clr, atisArr and the new clrArr)
   – the PDF, the step check and version 0.6.13 (after a rollback) read only that – and the keyed values as JSON
   under k_<key>. Order and choice of fields are each pilot's own setting (Můj účet → user.prefs).
   Keys know their field, so the ATIS can be written in whatever order it is spoken; digits go where the cursor is. */
self.ETL_ATIS = (function () {
'use strict';
let API = null;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pad = (s, n) => String(s).padStart(n, '0');
const PHON = { A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India', J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo', S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu' };
const APP_BASE = ['ILS', 'RNP', 'LOC', 'VOR', 'NDB', 'VISUAL', 'CIRCL'];
const CT = ['FEW', 'SCT', 'BKN', 'OVC', 'VV'];
const PRECIP = ['RA', 'SN', 'DZ', 'GR', 'PL'];
const ROUTE_RE = /^[A-Z]{2,5}\d[A-Z]$/;
// a route that is not a SID: heading, straight ahead (with "when passing", turn and heading), or RWY HDG from 0.6.14
const isStr = r => /^STRAIGHT/.test(r || '');
const isHdg = r => r === 'RWY HDG' || /^HDG\d*$/.test(r || '') || isStr(r);
// instead of a STAR: direct to a point of the arrival route ("DCT WW673")
const isDct = r => /^DCT/.test(r || '');
function strParse(r) { const o = { p: null, t: '', h: null }; for (const x of String(r || '').split(' ').slice(1)) { if (/^P\d*$/.test(x)) o.p = x.slice(1); else if (x === 'L' || x === 'R') o.t = x; else if (/^HDG\d*$/.test(x)) o.h = x.slice(3) } return o }
const strMake = o => 'STRAIGHT' + (o.p !== null ? ' P' + o.p : '') + (o.t ? ' ' + o.t : '') + (o.h !== null ? ' HDG' + o.h : '');
const REM_DEF = ['BIRDS', 'GNSS RFI', 'WORKS', 'TWY _ CLSD', 'LVP', 'RWY SLIPPERY', 'RWY TREATED'];

// dig = takes digits; skip = optional, reached through its key and shown only once used
const DEF = {
  atis: {
    info: { l: 'INFO', ph: 'D', h: 'Písmeno informace – „Delta“ je D.' },
    time: { l: 'ČAS', ph: '1320', dig: 1, d: 'čas vysílání ATIS („at time 1230“) – v nadpisu vedle letiště', h: 'Čas vysílání (UTC), čtyři číslice – „at time 1230“.' },
    app: { l: 'APP', ph: 'ILS', h: 'Typ přiblížení, varianta Z / Y / X, CAT II. Může zaznít před dráhou i po ní. Když nezazní, pište dál – číslice skočí do dalšího pole.' },
    rwy: { l: 'RWY', ph: '24', dig: 1, h: 'Dráha, dvě číslice. L, C nebo R přidáte tlačítkem.' },
    cond: { l: 'STAV RWY', ph: 'WET', dig: 1, skip: 1, h: 'Jak zazní: číslice = RWYCC (5 5 5 = 5/5/5), pokrytí 25–100 %, mm a číslice = hloubka, povrch. Jednou pro celou dráhu, po třetinách jen když se liší.' },
    tl: { l: 'TL', ph: '70', dig: 1, h: 'Převodní hladina: 7 0 = FL70, 1 1 0 = FL110.' },
    wind: { l: 'VÍTR', ph: '25008', dig: 1, h: 'Směr a rychlost bez lomítka: 2 5 0 0 8. Nárazy G, proměnlivý VRB, kolísání směru 220V280 a šest číslic (2 2 0 2 8 0).' },
    vis: { l: 'VIS', ph: 'CAVOK', dig: 1, h: 'CAVOK nebo 9999 jedním ťuknutím. Kilometry (1 0) i metry (4 0 0 0). Nízká dohlednost: RVR.' },
    rvr: { l: 'RVR', ph: '550', dig: 1, skip: 1, h: 'RVR v metrech, třetiny dráhy oddělte lomítkem: 5 5 0 / 6 0 0 / 5 0 0.' },
    wx: { l: 'JEVY', ph: '−RA', skip: 1, h: '− = slabý (light), + = silný (heavy). Pak popis a jev: − SH RA = −SHRA, light shower rain. Pak rovnou oblačnost.' },
    cld: { l: 'OBLAČNOST', ph: 'FEW 20', dig: 1, w: 1, h: 'Druh a výška – ve stovkách (2 0) i ve stopách (2 0 0 0), obojí je 020. Další vrstva = další druh. Pak Další ›.' },
    tdp: { l: 'T / DP', ph: '12/5', dig: 1, h: 'Teplota a rosný bod bez lomítka: 1 2 5 = 12/05, 5 3 = 05/03. Pod nulou − 2 / − 5.' },
    qnh: { l: 'QNH', ph: '1013', dig: 1, h: 'QNH: 1 0 1 3, nebo 9 8 9.' },
    trend: { l: 'TREND', ph: 'NOSIG', dig: 1, skip: 1, w: 1, h: 'TEMPO / BECMG nahoře, pak jako v ATIS: vítr 2 5 0 1 7 (G 2 7), dohlednost, jevy, oblačnost. NOSIG jedním ťuknutím.' }
  },
  clr: {
    route: { l: 'SID / TRAŤ', ph: 'SID', dig: 1, w: 1, ghost: 'sid', fix: 'sidFix', h: 'SID: plán z OFP potvrdíte ✓, jiný = bod z OFP a číslo s písmenem. Bez SID: STRAIGHT (straight ahead), nebo HDG a tři číslice.' },
    alt: { l: 'VÝŠKA', ph: '5000', dig: 1, h: 'Jedna až tři číslice = FL (8 0 = FL80), čtyři nebo pět = stopy (5 0 0 0 = 5000 ft, 1 2 0 0 0 = 12000 ft).' },
    sq: { l: 'SQUAWK', ph: '4521', dig: 1, h: 'Squawk, čtyři číslice 0–7.' },
    freq: { l: 'FREKVENCE', ph: '120.53', dig: 1, h: 'Odletová frekvence – úvodní 1 a tečku doplní aplikace: 2 0 5 3 = 120.53, 2 3 0 = 123.00. Když nezazněla, ťukněte Hotovo.' }
  },
  star: {
    route: { l: 'STAR', ph: 'STAR', dig: 1, w: 1, ghost: 'star', fix: 'starFix', h: 'Plán z OFP potvrdíte ✓. Jiný STAR: ťukněte bod a doplňte číslo a písmeno. Jen bod tratě (WW673): DCT a bod. Kurz: HDG a tři číslice.' },
    trans: { l: 'TRANSITION', ph: 'TRANS', dig: 1, skip: 1, vis: 1, h: 'Transition ze STAR na přiblížení, když ji dostanete: název nebo bod písmeny a číslicemi.' },
    app: { l: 'APP', ph: 'ILS', ghost: 'arrApp', h: 'Typ přiblížení. Hodnotu z ATIS ARR potvrdíte ✓.' },
    rwy: { l: 'RWY', ph: '24', dig: 1, ghost: 'arrRwy', h: 'Dráha. Hodnotu z ATIS ARR potvrdíte ✓.' }
  },
  taxi: {
    rwy: { l: 'RWY', ph: '24', dig: 1, ghost: 'depRwy', h: 'Dráha: z ATIS DEP potvrdíte ✓, jinak dvě číslice; strana L / C / R tlačítkem nahoře.' },
    hp: { l: 'HOLDING POINT', ph: 'A1', dig: 1, skip: 1, h: 'Holding point nebo intersection: HP, pak písmeno a číslo (A 1).' },
    via: { l: 'VIA', ph: 'B A1', dig: 1, w: 1, h: '' }
  },
  taxiA: {
    via: { l: 'VIA', ph: 'B A1', dig: 1, w: 1, h: '' },
    stand: { l: 'STAND', ph: '12', dig: 1, h: 'Stání: STAND a číslo (1 2), nebo písmeno a číslo (A 5).' }
  }
};
// VIA and the route name have no standing help text: the keypad and the chips above it say enough (warnings still show)
const TYPE_NAME = { atis: 'ATIS (DEP i ARR)', clr: 'Odletová clearance', star: 'Příletová clearance', taxi: 'Taxi – odlet', taxiA: 'Taxi – přílet' };
const PRESETS = {
  icao: { atis: ['info', 'time', 'app', 'rwy', 'cond', 'tl', 'wind', 'vis', 'rvr', 'wx', 'cld', 'tdp', 'qnh', 'trend'], clr: ['route', 'alt', 'sq', 'freq'], star: ['route', 'trans', 'app', 'rwy'], taxi: ['rwy', 'hp', 'via'], taxiA: ['via', 'stand'] },
  us: { atis: ['info', 'time', 'wind', 'vis', 'rvr', 'wx', 'cld', 'tdp', 'qnh', 'app', 'rwy', 'cond', 'tl', 'trend'], clr: ['route', 'alt', 'sq', 'freq'], star: ['route', 'trans', 'app', 'rwy'], taxi: ['rwy', 'hp', 'via'], taxiA: ['via', 'stand'] }
};
const OFF_DEF = { atis: ['time'] };
const FIELDS = { atisDep: { type: 'atis', title: 'ATIS DEP' }, clr: { type: 'clr', title: 'ATC clearance' }, taxiDep: { type: 'taxi', title: 'TAXI DEP' }, atisArr: { type: 'atis', title: 'ATIS ARR' }, clrArr: { type: 'star', title: 'Příletová clearance' }, atisDiv: { type: 'atis', title: 'ATIS DIVERT' }, taxiArr: { type: 'taxiA', title: 'TAXI ARR' } };
const isTaxi = f => f.type === 'taxi' || f.type === 'taxiA';
// ghost values: where they come from (slot tag, chip caption)
const GHOST_TAG = { sid: ['plán', 'plán OFP'], star: ['plán', 'plán OFP'], arrApp: ['z ATIS', 'z ATIS ARR'], arrRwy: ['z ATIS', 'z ATIS ARR'], depRwy: ['z ATIS', 'z ATIS DEP'] };

function presetCfg(p) { const o = { rem: REM_DEF.slice() }; for (const t in PRESETS[p]) o[t] = PRESETS[p][t].map(k => ({ k, on: !(OFF_DEF[t] || []).includes(k) })); return o }
function sanitize(c) {
  c = c && typeof c === 'object' ? c : {};
  const o = { rem: Array.isArray(c.rem) ? c.rem.filter(x => typeof x === 'string' && x.trim()).map(x => x === 'TWY CLSD' ? 'TWY _ CLSD' : x).slice(0, 12) : REM_DEF.slice() };
  for (const t of Object.keys(DEF)) {
    const seen = new Set();
    o[t] = (Array.isArray(c[t]) ? c[t] : []).filter(x => x && DEF[t][x.k] && !seen.has(x.k) && seen.add(x.k)).map(x => ({ k: x.k, on: x.on !== false }));
    PRESETS.icao[t].forEach((k, n) => { if (seen.has(k)) return; seen.add(k); const it = { k, on: !(OFF_DEF[t] || []).includes(k) }, a = n ? o[t].findIndex(x => x.k === PRESETS.icao[t][n - 1]) : -1; if (a >= 0) o[t].splice(a + 1, 0, it); else o[t].push(it) });
  }
  return o;
}
function userCfg() { const p = API && API.prefs(); return p && p.atis ? sanitize(p.atis) : presetCfg('icao') }
// all fields in the pilot's order; switched-off ones behave like optional fields: shown and kept only when another pilot filled them
const slotsOf = (type, cfg) => (cfg || userCfg())[type].map(c => Object.assign({ k: c.k }, DEF[type][c.k], c.on ? {} : { skip: 1, off: 1 }));

const noCond = () => ({ cc: '', s: [], p: [], d: [], last: '' });
function empty(type, dest) {
  if (type === 'atis') return { info: '', time: '', app: '', rwy: '', cond: noCond(), tl: '', wind: '', vis: '', rvr: '', wx: [], cld: [], tdp: '', qnh: '', trend: [] };
  if (type === 'clr') return { route: '', alt: '', sq: '', freq: '' };
  if (type === 'taxi') return { rwy: '', hp: '', via: [] };
  if (type === 'taxiA') return { via: [], stand: '' };
  return { route: '', trans: '', app: '', rwy: '' };   // arrival clearance: no altitude
}

// ---------- formatting (stored values stay as typed; the line is normalized) ----------
function windParts(r) {
  let s = r || '', vrb = false, v = null, g = null;
  if (s.startsWith('VRB')) { vrb = true; s = s.slice(3) }
  const vi = s.indexOf('V'); if (vi >= 0) { v = s.slice(vi + 1); s = s.slice(0, vi) }
  const gi = s.indexOf('G'); if (gi >= 0) { g = s.slice(gi + 1); s = s.slice(0, gi) }
  return { dir: vrb ? 'VRB' : s.slice(0, 3), spd: vrb ? s : s.slice(3), g, v };
}
// boxes and keypad as typed in the cockpit: 250/08, 250/08G18, 220V280; the line to the OFP spells it out: 250° 08 kt
function fmtWind(r, live) {
  if (!r) return ''; const p = windParts(r); let o = p.dir;
  if (p.spd || p.g !== null || p.v !== null) o += '/' + (live ? p.spd : pad(p.spd || '0', 2)); else if (live && p.dir.length === 3) o += '/';
  if (p.g !== null) o += 'G' + p.g;
  if (p.v !== null && (p.v || live)) o += ' ' + (p.v.length > 3 ? p.v.slice(0, 3) + 'V' + p.v.slice(3) : p.v + (p.v.length === 3 ? 'V' : ''));
  return live ? o : o.trim();
}
function windOut(r) {
  if (!r) return ''; const p = windParts(r); let o = p.dir + (/^\d{3}$/.test(p.dir) ? '°' : '');
  if (p.spd || p.g !== null || p.v !== null) o += ' ' + pad(p.spd || '0', 2) + (p.g !== null ? 'G' + p.g : '') + ' kt';
  if (p.v) o += ' ' + (p.v.length > 3 ? p.v.slice(0, 3) + 'V' + p.v.slice(3) : p.v);
  return o.trim();
}
const cldH = (h, live) => live ? h : h.length >= 4 ? pad(Math.round(parseInt(h, 10) / 100), 3) : pad(h, 3);
function fmtCld(a, live) { return (a || []).map(c => c.t === 'NSC' ? 'NSC' : c.t + (c.h ? cldH(c.h, live) : '') + (c.x || '')).join(' ') }
function fmtVis(v, live) { if (!v || live || !/^\d{1,2}$/.test(v)) return v || ''; const n = parseInt(v, 10); return n >= 10 ? '9999' : pad(n * 1000, 4) }
function fmtTdp(r, live) { if (!r) return ''; return r.split('/').map(p => { if (p === '') return ''; const neg = p.startsWith('-'); const n = p.replace('-', ''); return (neg ? '−' : '') + (live || !n ? n : pad(n, 2)) }).join('/') }
const collapse = s => s.length > 1 && s.every(x => x === s[0]) ? [s[0]] : s;
// order as in the runway condition report: RWYCC, coverage per third, depth of a loose contaminant, surface
function fmtCond(c) { if (!c) return ''; const p = c.p || [], d = (c.d || []).filter(x => x !== '');
  return [c.cc && 'RWYCC ' + c.cc.split('').join('/'), p.length ? collapse(p).join('/') + '%' : '', d.length ? collapse(d.map(x => String(+x))).join('/') + ' mm' : '', collapse(c.s || []).join('/')].filter(Boolean).join(' ') }
function fmtRoute(r) {
  r = r || ''; if (/^HDG\d+$/.test(r)) return 'HDG ' + r.slice(3); if (isDct(r)) return r.trim(); if (!isStr(r)) return r;
  const o = strParse(r), a = [];
  if (o.p !== null) a.push('PASSING ' + (o.p ? o.p + ' FT' : '…')); if (o.t) a.push(o.t === 'L' ? 'TURN LEFT' : 'TURN RIGHT'); if (o.h !== null) a.push('HDG ' + (o.h || '…'));
  return 'STRAIGHT AHEAD' + (a.length ? ', ' + a.join(' ') : '');
}
// a cleared altitude of up to three digits is a flight level (110 = FL110), four and more are feet (5000 ft)
const fmtAlt = (v, live) => !v ? '' : v.startsWith('FL') ? v : /^\d{1,3}$/.test(v) ? (live ? v : 'FL' + v) : v + ' ft';
// VHF frequencies are 118.000–136.975, so the leading 1 may be left out: 2 0 5 3 = 120.53, 2 3 0 = 123.00.
// Typed with the 1 it stays as it is – 1 then 1/2/3 means the 1 was typed, 2/3 or 1 then 8/9 means it was not.
const freqNorm = d => (d = String(d || ''), /^[23]/.test(d) || /^1[89]/.test(d) ? '1' + d : d);
const freqPre = n => n.length <= 6 && (n === '' || (n[0] === '1' && (n.length < 2 || '123'.includes(n[1])) && (n.length < 3 || (n[1] === '1' ? '89'.includes(n[2]) : n[1] === '3' ? n[2] <= '6' : true))));
function fmtFreq(d, live) { const n = freqNorm(d); if (n.length < 3) return n; const dec = n.slice(3); return n.slice(0, 3) + (dec || !live ? '.' + (live ? dec : dec.padEnd(2, '0')) : '') }
const prefixOnly = g => !!g && /^[−+]?(VC)?(SH|TS|FZ)?$/.test(g);
// a weather group has at most one descriptor: SH then FZ = two groups (VCSH FZFG), and there is no VCFZ
const glueTo = (last, t) => prefixOnly(last) && !(/^(SH|TS|FZ)$/.test(t) && /(SH|TS|FZ)$/.test(last)) && !(t === 'FZ' && /VC$/.test(last));
function atomsStr(a) {
  const out = []; let prev = null;
  for (const t of (a || [])) {
    const isD = /^\d$/.test(t), last = out.length ? out[out.length - 1] : null;
    const glue = last !== null && ((isD && (/\d$/.test(last) || CT.includes(prev))) || (!isD && (glueTo(last, t) || (PRECIP.includes(t) && PRECIP.includes(prev)))));
    if (glue) out[out.length - 1] = last + t; else out.push(t); prev = t;
  }
  return out.join(' ');
}
// TEMPO / BECMG groups read like the ATIS itself: the first number of a group with five digits is the wind
// (2 5 0 1 7 G 2 7 = 250/17G27), four digits or kilometres the visibility, digits after a cloud type its height
const TREND_KW = ['TEMPO', 'BECMG', 'NOSIG'];
function fmtTrend(a, live) {
  a = a || []; const out = []; let i = 0, first = true, prevT = null;
  const run = j => { let s = ''; while (j < a.length && /^\d$/.test(a[j])) s += a[j++]; return [s, j] };
  while (i < a.length) {
    const t = a[i];
    if (TREND_KW.includes(t)) { out.push(t); first = true; prevT = t; i++; continue }
    if (t === 'VRB' || /^\d$/.test(t)) {
      const vrb = t === 'VRB'; let [s, j] = run(vrb ? i + 1 : i);
      if (!vrb && CT.includes(prevT)) { out[out.length - 1] += cldH(s, live); prevT = 'H'; i = j; continue }
      if (vrb || (first && s.length >= 5 && +s.slice(0, 3) <= 360)) {
        let w = vrb ? 'VRB' + s.slice(0, 2) : s.slice(0, 5), rest = vrb ? s.slice(2) : s.slice(5);
        if (!rest && a[j] === 'G') { const [g, j2] = run(j + 1); w += 'G' + g.slice(0, 2); rest = g.slice(2); j = j2 }
        out.push(fmtWind(w, live && !rest && j >= a.length)); first = false; prevT = 'W';
        if (rest) { out.push(fmtVis(rest, live && j >= a.length)); prevT = 'VIS' }
        i = j; continue;
      }
      out.push(fmtVis(s, live && j >= a.length)); first = false; prevT = 'VIS'; i = j; continue;
    }
    const last = out.length ? out[out.length - 1] : null;
    if (last !== null && (glueTo(last, t) || (PRECIP.includes(t) && PRECIP.includes(prevT)) || ((t === 'CB' || t === 'TCU') && prevT === 'H'))) out[out.length - 1] = last + t; else out.push(t);
    first = false; prevT = t; i++;
  }
  return out.join(' ');
}
// taxi route: taxiways in order, HOLD SHORT / CROSS / BACKTRACK with the runway or taxiway they belong to
const VKW = { HS: 'HOLD SHORT', CROSS: 'CROSS', BKTRK: 'BACKTRACK', EXIT: 'EXIT' };
const isRwyI = x => /^RWY/.test(x || '');
// a named taxi route (ROUTE VENUS, BLUE LINE) is one token with a space – a taxiway, runway or HOLD SHORT never has one,
// and an older version shows it as plain text
const isNamed = x => / /.test(x || '');
const RT_MAX = 16;
const RT_ICON = '<svg class="rt-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="12.5" r="2"/><circle cx="12.5" cy="3.5" r="2"/><path d="M3.5 10.5V8a3 3 0 0 1 3-3h4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
function rtParse(x) { const s = String(x || ''); let m = /^ROUTE ?(.*)$/.exec(s); if (m) return { n: m[1], f: 'R' }; m = /^(.*?) ?LINE$/.exec(s); if (m) return { n: m[1], f: 'L' }; return { n: s.trim(), f: 'R' } }
const rtMake = (n, f) => f === 'L' ? n + ' LINE' : 'ROUTE ' + n;
// a coloured line gets a dot of its colour instead of the route icon – found faster on the chip row
const RT_COL = { BLUE: '#3b7be8', ORANGE: '#f28c28', GREEN: '#2fa556', RED: '#e04848', YELLOW: '#ecc62c', PURPLE: '#9157d6', PINK: '#e96aaa', WHITE: '#f4f4f4', BROWN: '#9a6430', GREY: '#8e8e8e', GRAY: '#8e8e8e', BLACK: '#1b1b1b' };
const rtMark = x => { const c = RT_COL[rtParse(x).n]; return c ? `<i class="rt-dot" style="background:${c}"></i>` : RT_ICON };
function viaSegs(a) {
  const seg = []; let prev = null;
  (a || []).forEach((x, i) => {
    if (isNamed(x)) seg.push({ t: x.trim(), i });
    else {
      const t = VKW[x] || (isRwyI(x) ? 'RWY ' + x.slice(3) : x);
      if (prev && (prev === 'HS' || prev === 'CROSS' || prev === 'EXIT' || (prev === 'BKTRK' && isRwyI(x)))) seg[seg.length - 1].t += ' ' + t; else seg.push({ t });
    }
    prev = x;
  });
  return seg;
}
function fmtVia(a) { return viaSegs(a).map(s => s.t).join(', ').trim() }
function fmtSlot(k, v, live, out) {
  switch (k) {
    case 'wind': return out ? windOut(v) : fmtWind(v, live); case 'cld': return fmtCld(v, live); case 'vis': return fmtVis(v, live); case 'tdp': return fmtTdp(v, live);
    case 'cond': return fmtCond(v); case 'route': return fmtRoute(v); case 'alt': return fmtAlt(v, live); case 'freq': return fmtFreq(v, live);
    case 'wx': return atomsStr(v); case 'trend': return fmtTrend(v, live); case 'via': return fmtVia(v); default: return v || '';
  }
}
function outSlot(k, v) {
  const s = fmtSlot(k, v, false, true); if (!s) return '';
  return k === 'info' ? 'INFO ' + s : k === 'time' ? s + 'Z' : k === 'rwy' ? 'RWY ' + s : k === 'tl' ? 'TL' + s : k === 'qnh' ? 'Q' + s : k === 'rvr' ? 'RVR ' + s : k === 'sq' ? 'SQ ' + s
    : k === 'hp' ? 'HP ' + s : k === 'via' ? 'VIA ' + s : k === 'stand' ? 'STAND ' + s : k === 'trans' ? 'TRANS ' + s : s;
}
function lineOf(type, v, note, cfg) { const a = slotsOf(type, cfg).map(s => s.k === 'rwy' ? outSlot('rwy', rwyText(v)) : type === 'atis' && PER.includes(s.k) ? perText(v, s.k, false, true) : outSlot(s.k, v[s.k])); if (note) a.push(note); return a.filter(Boolean).join(' · ') }

// ---------- OFP context ----------
// planned procedures: the nav log names the SID on the leg out of the departure (KOK7S) and the STAR on the leg into the
// destination (BISBA3X). When the last leg only says "STAR", there is no STAR plan – on a short flight the SID must not
// be taken for it (LOWW–LKPR: LANUX6B). The fix is the name without number and letter, or the point before the destination.
function plan(o) {
  const W = (o.wpts || []).filter(p => !p.rvsm), last = W.length - 1;
  const sid = (W.slice(1, Math.min(4, last)).find(p => ROUTE_RE.test(p.awy || '')) || {}).awy || '';
  const star = last > 1 && ROUTE_RE.test(W[last].awy || '') && W[last].awy !== sid ? W[last].awy : '';
  const named = p => p && /^[A-Z]{2,5}$/.test(p.wpt || '') && !/^TO[CD]$/.test(p.wpt);
  const toks = String(o.route || '').split(/\s+/).map(t => t.split('/')[0]).filter(t => /^[A-Z]{2,5}$/.test(t) && t !== 'DCT');
  const entry = (W.slice(1, last).reverse().find(named) || {}).wpt || '';
  const fix = n => n ? n.replace(/\d[A-Z]$/, '') : '';
  return { sid, sidFix: fix(sid) || toks[0] || '', star, starFix: fix(star) || entry || toks[toks.length - 1] || '' };
}
// destination ATIS and arrival clearance stay with the destination; a divert gets its own ATIS
const aptOf = (o, key) => key === 'atisDep' || key === 'clr' || key === 'taxiDep' ? (o.dep || '') : key === 'atisDiv' || key === 'taxiArr' ? (API.arrApt(o) || '') : (o.des || '');
function load(o, key) {
  const t = FIELDS[key].type; let st = null;
  try { st = JSON.parse(API.ofpVal(o, 'k_' + key) || 'null') } catch (e) { st = null }
  const e = empty(t, key === 'clr' ? o.des : ''), text = String(API.ofpVal(o, key) || '');
  // the keyed values count only while the stored line is theirs; a line written elsewhere (an older version, by hand) wins and becomes the note
  if (!st || typeof st !== 'object' || !st.v || st.line !== text) return { v: e, note: text, saved: false, text, prev: [] };
  const v = Object.assign(e, st.v);
  if (t === 'atis') { if (!v.cond || typeof v.cond !== 'object') v.cond = noCond(); if (!Array.isArray(v.cond.p)) v.cond.p = []; if (!Array.isArray(v.cond.d)) v.cond.d = []; for (const a of ['wx', 'cld', 'trend']) if (!Array.isArray(v[a])) v[a] = [] }
  if ((t === 'taxi' || t === 'taxiA') && !Array.isArray(v.via)) v.via = [];
  return { v, note: String(st.note || ''), saved: true, text, prev: Array.isArray(st.prev) ? st.prev.slice(-5) : [] };
}
function save(o, key, st, quiet) {
  if (!quiet) LAST_ED[o.ofpId + '|' + key] = Date.now();
  const line = lineOf(FIELDS[key].type, st.v, (st.note || '').trim());
  API.ofpSet(o.ofpId, 'k_' + key, JSON.stringify(Object.assign({ v: st.v, note: st.note || '', line }, st.prev && st.prev.length ? { prev: st.prev.slice(-5) } : {})));
  API.ofpSet(o.ofpId, key, line);
}
function ghostVal(f, k) {
  const g = DEF[f.type][k] && DEF[f.type][k].ghost; if (!g) return '';
  if (g === 'sid' || g === 'star') return plan(f.o)[g];
  if (g === 'depRwy') return load(f.o, 'atisDep').v.rwy;
  const a = load(f.o, 'atisArr').v; return g === 'arrApp' ? a.app : a.rwy;
}
const fixVal = (f, k) => { const x = DEF[f.type][k] && DEF[f.type][k].fix; return x ? plan(f.o)[x] : '' };
// earlier entries from all OFPs at the same airport, newest first
function history(f, k) {
  const apt = aptOf(f.o, f.key), out = [];
  const keys = f.type === 'atis' || k === 'rwy' ? ['atisDep', 'atisArr', 'atisDiv', 'clrArr', 'taxiDep'] : f.type === 'clr' ? ['clr'] : f.type === 'star' ? ['clrArr'] : f.type === 'taxi' ? ['taxiDep'] : ['taxiArr'];
  const list = API.ofps().filter(x => x.ofpId !== f.o.ofpId).sort((a, b) => String(b.date || '') + (b.std || '') > String(a.date || '') + (a.std || '') ? 1 : -1);
  const seen = new Set();
  for (const x of list) for (const kk of keys) {
    if (aptOf(x, kk) !== apt) continue; const raw = x.fill && x.fill['k_' + kk]; if (!raw) continue;
    let st; try { st = JSON.parse(raw) } catch (e) { continue }
    const val = st && st.v && st.v[k];
    if (Array.isArray(val)) { if (!val.length || !val.every(x => typeof x === 'string')) continue }   // a taxi route
    else if (typeof val !== 'string' || !val || isHdg(val) || (k === 'rwy' && !/^\d{2}[LCR]?$/.test(val)) || (k === 'route' && !ROUTE_RE.test(val) && !/^DCT [A-Z0-9]{2,7}$/.test(val))) continue;
    const id = JSON.stringify(val); if (!seen.has(id)) { seen.add(id); out.push(val) } if (out.length >= 6) return out;
  }
  return out;
}

// ---------- cursor ----------
let ACT = null, HINT = null, VIS = null;
const idxOf = (f, k) => f.L.findIndex(s => s.k === k);
function hasVal(f, i) {
  const s = f.L[i]; if (!s) return false; const k = s.k, v = f.v[k];
  if (k === 'cond') return condHas(v) || perHas(f.v, 'cond'); if (k === 'cld') return v.length > 0 || f.v.vis === 'CAVOK';
  return Array.isArray(v) ? v.length > 0 : !!v;
}
const freshOf = (f, i) => hasVal(f, i) && !['cond', 'wx', 'trend', 'via'].includes(f.L[i].k);
function setSlot(f, i) { if (ACT.r2) r2End(f); ACT.rw = null; ACT.s = i; ACT.fresh = freshOf(f, i) }
function focusK(f, k) { const i = idxOf(f, k); if (i >= 0) { ACT.s = i; ACT.fresh = false } return i >= 0 }
// a finished field: an empty APP right after the runway first (the approach may follow it), then the next empty field
function advFrom(f, i) {
  const L = f.L;
  if (L[i] && L[i].k === 'rwy') { const a = idxOf(f, 'app'); if (a >= 0 && !hasVal(f, a)) { setSlot(f, a); return } }
  for (let j = i + 1; j < L.length; j++) if (!L[j].skip && !hasVal(f, j)) { setSlot(f, j); return }
  for (let j = i + 1; j < L.length; j++) if (!L[j].skip) { setSlot(f, j); return }
}
const adv = f => advFrom(f, ACT.s);
// a key that completes a field: forward in the spoken order the cursor continues after it, a late item leaves it in place
function completeK(f, k) { const i = idxOf(f, k); if (i >= 0 && i >= ACT.s) advFrom(f, i) }
function nextDig(f, i) { const L = f.L; for (let j = i + 1; j < L.length; j++) if (L[j].dig && !L[j].skip && !hasVal(f, j)) return j; for (let j = i + 1; j < L.length; j++) if (L[j].dig && !L[j].skip) return j; return -1 }
function nextIdx(f) { for (let j = ACT.s + 1; j < f.L.length; j++) if (!f.L[j].skip) return j; return -1 }
function firstEmpty(f) { const i = f.L.findIndex((s, j) => !s.skip && !hasVal(f, j)); return i < 0 ? 0 : i }
function clearSlot(f, k) { f.v[k] = k === 'cld' || k === 'wx' || k === 'trend' || k === 'via' ? [] : k === 'cond' ? noCond() : ''; if (k === 'rwy' && f.v.rwy2) f.v.rwy2 = '' }
function back1(f) { let j = ACT.s - 1; while (j > 0 && f.L[j].skip && !hasVal(f, j)) j--; if (j >= 0) { ACT.s = j; ACT.fresh = false } }
const appParts = s => { const m = String(s || '').match(/^(\S+)(?: ([XYZ]))?( CAT II)?$/); return m ? { b: m[1], x: m[2] || '', c: !!m[3] } : { b: '', x: '', c: false } };
const appStr = p => p.b ? p.b + (p.x ? ' ' + p.x : '') + (p.c ? ' CAT II' : '') : '';

// ---------- keys (pure: change f.v and ACT) ----------
function apply(f, code) {
  const k = f.L[ACT.s].k;
  if (code === 'bk') { backspace(f, k); return }
  const i = code.indexOf(':'), t = code.slice(0, i), val = code.slice(i + 1);
  switch (t) {
    case 'let': letter(f, k, val); break;
    case 'd': digit(f, k, val); break;
    case 'tok': token(f, k, val); break;
    case 'rc': { const c = f.v.cond; if (c.s.length < 3) c.s.push(val); else HINT = 'Stav dráhy má nejvýš tři třetiny. Opravíte ho ⌫.'; c.last = 's'; ACT.fresh = false; break }
    case 'rp': { const c = f.v.cond; if (c.p.length < 3) c.p.push(val); else HINT = 'Pokrytí má nejvýš tři třetiny. Opravíte ho ⌫.'; c.last = 'p'; ACT.fresh = false; break }
    case 'rd': { const c = f.v.cond; if (c.d.length < 3) { c.d.push(''); c.last = 'd' } else HINT = 'Hloubka má nejvýš tři třetiny. Opravíte ji ⌫.'; ACT.fresh = false; break }
    case 'wx': { if (ACT.fresh && k === 'wx') f.v.wx = []; ACT.fresh = false; (k === 'trend' ? f.v.trend : f.v.wx).push(val); break }
    case 'tr': trendKey(f, val); break;
    case 'side': { const r = taxiRwy(f, k); if (r) r.set(r.s === val ? '' : val); ACT.fresh = false; break }
    case 'rt': { rtEnd(f); focusK(f, 'via'); f.v.via.push(rtMake('', 'R')); ACT.nm = { i: f.v.via.length - 1 }; break }
    case 'rtk': { if (!isNamed(val)) break; focusK(f, 'via'); const a = f.v.via;
      if (rtOn(f)) { a[ACT.nm.i] = val; ACT.nm = null } else if (a[a.length - 1] !== val) a.push(val); ACT.fresh = false; break }
    case 'rtq': { const j = val.indexOf(':'), i = +val.slice(0, j), x = val.slice(j + 1), a = f.v.via;
      if (!isNamed(x) || !(i >= 0) || i >= a.length || !a.slice(i).every(t => /^[A-Z]$/.test(t)) || !rtParse(x).n.startsWith(a.slice(i).join(''))) break;
      focusK(f, 'via'); a.splice(i, a.length - i, x); ACT.fresh = false; break }
    case 'rtf': if (rtOn(f)) { const a = f.v.via, p = rtParse(a[ACT.nm.i]); a[ACT.nm.i] = rtMake(p.n, val === 'L' ? 'L' : 'R') } break;
    case 'rtok': rtEnd(f); break;
    case 'chip': f.v[k] = val; ACT.fresh = false; adv(f); break;
    case 'chipj': try { const x = JSON.parse(val); if (Array.isArray(x)) f.v[k] = x } catch (e) { } ACT.fresh = false; break;
    case 'gh': { const g = ghostVal(f, k); if (g) { f.v[k] = g; ACT.fresh = false; adv(f) } break }
    case 'pre': f.v.route = val; ACT.fresh = false; HINT = 'Doplňte číslo a písmeno procedury, např. 7 S.'; break;
    case 'clean': { const info = f.v.info; Object.assign(f.v, empty(f.type, f.type === 'clr' ? f.o.des : ''), { info }); if (f.type === 'atis') { f.v.rwy2 = ''; f.v.per = {} } ACT.newAtis = null; ACT.s = 0; ACT.fresh = false; adv(f); break }
  }
}
// ---------- named taxi route: while it is being typed (ACT.nm) letters and digits make one word ----------
function rtOn(f) { if (!ACT || !ACT.nm || !isTaxi(f)) return false; const x = f.v.via[ACT.nm.i]; if (x != null && isNamed(x)) return true; ACT.nm = null; return false }
// the name is finished: an empty one leaves nothing behind
function rtEnd(f) { if (!rtOn(f)) return; const a = f.v.via, i = ACT.nm.i; if (!rtParse(a[i]).n) a.splice(i, 1); ACT.nm = null }
function rtType(f, ch) {
  const a = f.v.via, i = ACT.nm.i, p = rtParse(a[i]);
  if (p.n.length >= RT_MAX) { HINT = 'Název trasy má nejvýš ' + RT_MAX + ' znaků.'; return }
  a[i] = rtMake(p.n + ch, p.f);
}
// the keypad leaves a field (another field, closed): an empty name is dropped, the field saved
function rtDrop(p) {
  if (!p || !p.nm || p.mode) return; const i = p.nm.i; p.nm = null;
  const f = ctxOf(p.oid, p.key); if (!f || !isTaxi(f)) return; const x = f.v.via[i];
  if (x != null && isNamed(x) && !rtParse(x).n) { f.v.via.splice(i, 1); save(f.o, f.key, { v: f.v, note: f.st.note, prev: f.prev }) }
}
// names used at an airport (both taxi fields of all OFPs), newest first; one field can be left out (the one being typed)
function rtUsed(apt, skipO, skipK, max) {
  const out = []; if (!apt || !API) return out;
  const list = API.ofps().slice().sort((a, b) => String(b.date || '') + (b.std || '') > String(a.date || '') + (a.std || '') ? 1 : -1);
  for (const x of list) for (const kk of ['taxiDep', 'taxiArr']) {
    if (x.ofpId === skipO && kk === skipK) continue;
    if (aptOf(x, kk) !== apt) continue; const raw = x.fill && x.fill['k_' + kk]; if (!raw) continue;
    let st; try { st = JSON.parse(raw) } catch (e) { continue }
    const via = st && st.v && st.v.via; if (!Array.isArray(via)) continue;
    for (const t of via) if (typeof t === 'string' && isNamed(t) && rtParse(t).n && !out.includes(t)) { out.push(t); if (max && out.length >= max) return out }
  }
  return out;
}
// every airport with the names used there – for the list in Můj účet / Správa
function rtUsedAll() {
  const m = {}; if (!API) return m;
  const list = API.ofps().slice().sort((a, b) => String(b.date || '') + (b.std || '') > String(a.date || '') + (a.std || '') ? 1 : -1);
  for (const x of list) for (const kk of ['taxiDep', 'taxiArr']) {
    const a = aptOf(x, kk), raw = a && x.fill && x.fill['k_' + kk]; if (!raw) continue;
    let st; try { st = JSON.parse(raw) } catch (e) { continue }
    const via = st && st.v && st.v.via; if (!Array.isArray(via)) continue;
    const out = m[a] || (m[a] = []);
    for (const t of via) if (typeof t === 'string' && isNamed(t) && rtParse(t).n && !out.includes(t)) out.push(t);
  }
  return m;
}
// the company list (Můj účet / Správa → Taxi trasy): { apt: '' = every airport, name, form, on }
const rtList = () => { try { return (API && API.taxiRoutes && API.taxiRoutes()) || [] } catch (e) { return [] } };
const rtPredOn = () => { const p = API && API.prefs && API.prefs(); return !(p && p.rtPred === false) };
// what the keypad offers – only the saved list (Můj účet / Správa → Taxi trasy): here = this airport, glob = every airport.
// Names typed in OFPs are not offered until somebody saves them (the keypad and the OFP page offer that).
function rtKnown(f) {
  if (!rtPredOn()) return { here: [], glob: [] };
  const apt = aptOf(f.o, f.key), L = rtList(), by = (a, b) => a.name.localeCompare(b.name);
  const off = new Set(apt ? L.filter(r => !r.on && r.apt === apt).map(r => r.name) : []);
  const here = apt ? L.filter(r => r.on && r.apt === apt).sort(by).map(r => rtMake(r.name, r.form)) : [];
  const glob = L.filter(r => r.on && !r.apt && !off.has(r.name)).sort(by).map(r => rtMake(r.name, r.form)).filter(x => !here.some(y => rtParse(y).n === rtParse(x).n));
  return { here, glob };
}
// letters just typed as taxiways that may start a saved route: B → BLUE LINE, B L → BLUE LINE.
// The longest run of single letters at the end that still fits wins (B O: no route "BO…", so O → ORANGE LINE).
function rtQuick(f) {
  const a = f.v.via || [], K = rtKnown(f), all = K.here.concat(K.glob); if (!all.length) return null;
  let s = a.length; while (s > 0 && /^[A-Z]$/.test(a[s - 1]) && a.length - s < RT_MAX) s--;
  for (let i = s; i < a.length; i++) { const p = a.slice(i).join(''), m = all.filter(x => rtParse(x).n.startsWith(p)); if (m.length) return { i, p, m } }
  return null;
}
// a new name (typed via Trasa…) that is not in the list for this airport: the keypad and the OFP page offer to save it.
// "Ne" is remembered on this device; a route taken off the list for the airport is not offered again.
const RT_NO = 'etl.rtNo';
function rtNoList() { try { const x = JSON.parse(localStorage.getItem(RT_NO) || '[]'); return Array.isArray(x) ? x : [] } catch (e) { return [] } }
function rtNoAdd(k) { try { const l = rtNoList(); if (!l.includes(k)) l.push(k); localStorage.setItem(RT_NO, JSON.stringify(l.slice(-300))) } catch (e) { } }
function rtAsk(f) {
  if (!isTaxi(f) || !rtPredOn() || !API || !API.rtSave) return null;
  const apt = aptOf(f.o, f.key); if (!apt) return null;
  const L = rtList(), no = rtNoList(), a = f.v.via || [], typing = ACT && ACT.nm && ACT.oid === f.o.ofpId && ACT.key === f.key ? ACT.nm.i : -1;
  for (let i = a.length - 1; i >= 0; i--) {
    if (i === typing || !isNamed(a[i])) continue; const p = rtParse(a[i]); if (!p.n) continue;
    if (L.some(r => r.name === p.n && (r.apt === apt || (!r.apt && r.on))) || no.includes(apt + '|' + p.n)) continue;
    return { apt, name: p.n, form: p.f, tok: a[i] };
  }
  return null;
}
const rtAskKey = q => q.apt + '|' + q.name + '|' + q.form;
function rtSaveKey(v) { const [apt, name, form] = String(v).split('|'); return !!(API && API.rtSave && API.rtSave(apt, name, form === 'L' ? 'L' : 'R')) }
// under the taxi field on the OFP page: a quiet line, never in the way of the keypad
function rtAskHTML(f) {
  const q = rtAsk(f); if (!q) return '';
  const o = esc(f.o.ofpId), k = esc(f.key), v = esc(rtAskKey(q));
  return `<div class="rt-ask"><span>Uložit ${rtMark(q.tok)}<b>${esc(q.tok)}</b> do tras ${esc(q.apt)}? Příště se nabídne po prvním písmenu.</span>
    <span class="rt-ask-b"><button type="button" class="btn sm" data-ak-rts="${v}" data-ak-o="${o}" data-ak-f="${k}">Uložit</button><button type="button" class="linkbtn" data-ak-rtno="${v}" data-ak-o="${o}" data-ak-f="${k}">Ne</button></span></div>`;
}
// the row above the keypad in VIA: routes of the airport + "Trasa…"; while a name is typed: ✓, its form and the saved names
// that start the same (B → BLUE LINE) – a tap writes the whole name and its form and goes back to the taxiways
function rtChips(f, ch, nm) {
  const apt = aptOf(f.o, f.key), K = rtKnown(f);
  const kchip = x => `<button type="button" class="ak-chip rtk" data-ak="rtk:${esc(x)}">${rtMark(x)}${esc(x)}</button>`;
  if (nm) {
    const cur = f.v.via[ACT.nm.i], p = rtParse(cur);
    let h = p.n ? `<button type="button" class="ak-chip ok" data-ak="rtok:">✓ ${esc(cur)}<small>pak pojezdové dráhy</small></button>` : '<button type="button" class="ak-chip pre" data-ak="rtok:">Zrušit trasu</button>';
    h += '<span class="ak-cl">Tvar:</span>' + ['R', 'L'].map(x => `<button type="button" class="ak-chip${p.f === x ? ' on' : ''}" data-ak="rtf:${x}">${x === 'R' ? 'ROUTE …' : '… LINE'}</button>`).join('');
    const fit = x => x !== cur && (!p.n || rtParse(x).n.startsWith(p.n));
    const a = K.here.filter(fit), b = K.glob.filter(fit);
    if (a.length) h += `<span class="ak-cl">Na ${esc(apt)}:</span>` + a.map(kchip).join('');
    if (b.length) h += `<span class="ak-cl">${a.length ? 'Všude:' : 'Trasy:'}</span>` + b.map(kchip).join('');
    return h;
  }
  // classic keypad: the letters just typed may be a saved route – one tap swaps them for it (B → BLUE LINE)
  const Q = rtQuick(f);
  if (Q) ch = `<span class="ak-cl">${esc(Q.p)} →</span>` + Q.m.map(x => `<button type="button" class="ak-chip rtk rtq" data-ak="rtq:${Q.i}:${esc(x)}">${rtMark(x)}${esc(x)}</button>`).join('') + ch;
  ch += `<button type="button" class="ak-chip q" data-ak="rt:">${RT_ICON}Trasa…</button>`;
  const A = rtAsk(f);
  if (A) ch += `<button type="button" class="ak-chip sv" data-ak="rts:${esc(rtAskKey(A))}">☆ Uložit ${esc(A.tok)}<small>do tras ${esc(A.apt)}</small></button>`;
  return ch;
}
function backspace(f, k) {
  if (rtOn(f)) { const a = f.v.via, i = ACT.nm.i, p = rtParse(a[i]); if (p.n) a[i] = rtMake(p.n.slice(0, -1), p.f); else { a.splice(i, 1); ACT.nm = null } return }
  if (k === 'rwy' && (ACT.r2 || rwyX(f.v.rwy2))) {
    // ⌫ goes from the end of "24/30": the other runways first, the "/" ends the extra runway
    const s = ACT.r2 ? String(f.v.rwy2 || '') : rwyX(f.v.rwy2); ACT.fresh = false;
    if (!s || s.endsWith('/')) { f.v.rwy2 = s.replace(/\/$/, ''); ACT.r2 = false } else { f.v.rwy2 = s.slice(0, -1); ACT.r2 = true } return }
  if (ACT.fresh) { clearSlot(f, k); ACT.fresh = false; return }
  const v = f.v;
  if (k === 'cld') { const c = v.cld[v.cld.length - 1]; if (!c) { back1(f); return } if (c.x) c.x = ''; else if (c.h) c.h = c.h.slice(0, -1); else v.cld.pop(); return }
  if (k === 'cond') {
    const c = v.cond, rm = w => { if (w === 'cc' && c.cc) { c.cc = c.cc.slice(0, -1); return true } if ((w === 's' || w === 'p') && c[w].length) { c[w].pop(); return true }
      if (w === 'd' && c.d.length) { const x = c.d[c.d.length - 1]; if (x.length) c.d[c.d.length - 1] = x.slice(0, -1); else { c.d.pop(); c.last = '' } return true } return false };
    const order = [c.last || 's'].concat(['d', 'p', 's', 'cc'].filter(w => w !== c.last)); if (!order.some(rm)) back1(f); return;
  }
  if (k === 'wx' || k === 'trend') { if (v[k].length) v[k].pop(); else back1(f); return }
  if (k === 'via') { const a = v.via, last = a[a.length - 1]; if (!a.length) { back1(f); return } if (VKW[last] || isNamed(last) || last.length <= 1 || last === 'RWY') a.pop(); else a[a.length - 1] = last.slice(0, -1); return }
  if (k === 'route' && isDct(v.route)) { v.route = v.route.length > 4 ? v.route.slice(0, -1) : ''; return }
  if (k === 'app') { const p = appParts(v.app); if (!v.app) { back1(f); return } if (p.c) p.c = false; else if (p.x) p.x = ''; else p.b = ''; v.app = appStr(p); return }
  if (k === 'route' && isStr(v.route)) {
    const o = strParse(v.route);
    if (o.h !== null) o.h = o.h ? o.h.slice(0, -1) : null; else if (o.t) o.t = ''; else if (o.p !== null) o.p = o.p ? o.p.slice(0, -1) : null; else { v.route = ''; return }
    v.route = strMake(o); return;
  }
  const s = v[k] || ''; if (!s) { back1(f); return }
  v[k] = k === 'info' || ['CAVOK', 'VRB', 'FL', 'RWY HDG', 'HDG'].includes(s) ? '' : s.slice(0, -1);
}
function letter(f, k, L) {
  const v = f.v, fresh = ACT.fresh; ACT.fresh = false;
  if (rtOn(f)) { rtType(f, L); return }
  if (isTaxi(f)) { taxiLetter(f, k, L, fresh); return }
  if (k === 'info') {
    const others = f.L.some((s, i) => s.k !== 'info' && hasVal(f, i));
    const bk0 = f.o.ofpId + '|' + f.key, old = (BASE[bk0] && BASE[bk0].info === v.info) || ACT.wantNew;
    if (f.type === 'atis' && v.info && L !== v.info && others && f.prev && !old) { v.info = L; adv(f); return }
    if (f.type === 'atis' && v.info && L !== v.info && others && f.prev) {
      ACT.wantNew = false;
      const last = f.prev[f.prev.length - 1], snap = JSON.stringify(Object.assign({}, v, { info: '' }));
      // a mistyped letter right after the switch is replaced, not archived
      // fields rewritten before the letter (time first, then E → F) belong to the new ATIS: the old one keeps its own values
      const bk = f.o.ofpId + '|' + f.key, b = BASE[bk], av = JSON.parse(JSON.stringify(v));
      if (b && b.info === v.info) for (const s2 in av) if (s2 !== 'info' && b[s2] !== undefined && !/^(""|\[\]|null|\{\})$/.test(JSON.stringify(b[s2])) && JSON.stringify(b[s2]) !== JSON.stringify(av[s2])) av[s2] = JSON.parse(JSON.stringify(b[s2]));
      delete BASE[bk];
      if (!(last && JSON.stringify(Object.assign({}, last.v, { info: '' })) === snap)) f.prev.push({ info: v.info, v: av, line: lineOf(f.type, av, '') });
      const from = f.prev[f.prev.length - 1].info; v.info = L; ACT.newAtis = from;
      HINT = `Nový ATIS ${L}: hodnoty z ${from} zůstaly. Přepište, co se změnilo – ťuknutím na pole nebo Další ›.`;
      adv(f); return;
    }
    v.info = L; adv(f); return;
  }
  if (k === 'trans') { if (fresh) v.trans = ''; if (String(v.trans || '').length < 7) v.trans = (v.trans || '') + L; return }
  if (k === 'route') {
    if (isDct(v.route) && !fresh) { const p = v.route.slice(4); if (p.length < 7) v.route = 'DCT ' + p + L; return }
    if (fresh || isHdg(v.route) || isDct(v.route)) v.route = ''; if (v.route.length < 9) v.route += L; if (ROUTE_RE.test(v.route)) adv(f);
  }
}
// ---------- taxi: runway, holding point / stand and the taxiways in the order they are spoken ----------
const viaTail = /^[A-Z]{1,2}\d?$/;   // a taxiway that can still take a digit (A, TA, B1)
function viaLetter(f, L) {
  const a = f.v.via, last = a[a.length - 1];
  a.push(L);   // a letter always starts a taxiway – the runway side (24R) has its own keys
}
function taxiLetter(f, k, L, fresh) {
  const v = f.v;
  if (k === 'hp' || k === 'stand') { if (fresh) v[k] = ''; if (/^[A-Z]?$/.test(v[k])) { v[k] += L; return } }
  if (k !== 'via') focusK(f, 'via');
  viaLetter(f, L);
}
// a digit in the route belongs to the taxiway or runway it follows; with nothing to join it is the runway (departure) or the stand (arrival)
function viaDigit(f, d) {
  const a = f.v.via, last = a[a.length - 1];
  if (last && isRwyI(last)) { if (/^RWY\d?$/.test(last)) { a[a.length - 1] = last + d; return true } return false }
  if (last === 'EXIT') { a.push(d); return true }
  if (last && VKW[last]) { a.push('RWY' + d); return true }
  if (last && /^\d$/.test(last)) { a[a.length - 1] = last + d; return true }   // exit 15
  if (last && viaTail.test(last)) { a[a.length - 1] = last + d; return true }
  return false;
}
// runway side in taxi: L / C / R keys shown above the keypad right after a runway number (RWY 24 → 24R), never a taxiway letter
function taxiRwy(f, k) {
  if (!isTaxi(f)) return null;
  if (k === 'rwy') { const m = /^(\d{2})([LCR]?)$/.exec(f.v.rwy || ''); return m ? { b: m[1], s: m[2], set: s => { f.v.rwy = m[1] + s } } : null }
  if (k === 'via') { const a = f.v.via || [], i = a.length - 1, m = /^RWY(\d{2})([LCR]?)$/.exec(a[i] || ''); return m ? { b: m[1], s: m[2], set: s => { a[i] = 'RWY' + m[1] + s } } : null }
  return null;
}
function taxiToken(f, k, val) {
  const v = f.v, a = v.via, last = a[a.length - 1];
  switch (val) {
    case 'RWY':
      if (f.type === 'taxiA' || (k === 'via' && VKW[last])) { focusK(f, 'via'); a.push('RWY'); return }
      if (focusK(f, 'rwy')) ACT.fresh = hasVal(f, ACT.s); return;
    case 'HP': case 'STAND': { const key = val === 'HP' ? 'hp' : 'stand'; if (focusK(f, key)) ACT.fresh = hasVal(f, ACT.s); return }
    case 'VIA': focusK(f, 'via'); return;
    case 'HS': case 'CROSS': case 'BKTRK': case 'EXIT': focusK(f, 'via'); a.push(val); return;
    case 'SPOJIT': {
      focusK(f, 'via'); const b = a[a.length - 2];
      if (a.length >= 2 && /^[A-Z]$/.test(b) && /^[A-Z]\d{0,2}$/.test(last)) a.splice(-2, 2, b + last); else HINT = 'SPOJIT udělá ze dvou písmen jednu dráhu: T A → TA.';
      return;
    }
  }
}
// which digit may come next: directions 000–360, runway 01–36, ATIS time 0000–2359, QNH 930–1069, TL from 1
const dirOk = (p, d) => p.length === 0 ? d <= 3 : p.length === 1 ? (p !== '3' || d <= 6) : p.length === 2 ? (p !== '36' || d === 0) : false;
const rwyOk = (p, n) => p === '' ? n <= 3 : p === '0' ? n >= 1 : p === '3' ? n <= 6 : true;
function okDigit(v, k, d, fresh) {
  if (!/^\d$/.test(d)) return true; const n = +d;
  const val = x => fresh ? '' : (v[x] || '');
  switch (k) {
    case 'rwy': { if (ACT && ACT.r2) { const x = String(v.rwy2 || '').split('/').pop(); return !/^\d{2}/.test(x) && rwyOk(x, n) }
      const p = /[LCR]$/.test(val('rwy')) || val('rwy').length >= 2 ? '' : val('rwy'); return rwyOk(p, n) }
    case 'via': {
      const a = v.via || [], last = a[a.length - 1];
      if (last && isRwyI(last)) return /^RWY\d?$/.test(last) && rwyOk(last.slice(3), n);
      if (last === 'EXIT' || (last && /^\d$/.test(last))) return true;
      if (last && VKW[last]) return n <= 3;
      if (last && viaTail.test(last)) return true;
      if ('stand' in v) return true;   // arrival: goes to the stand
      return rwyOk(/^\d$/.test(v.rwy || '') ? v.rwy : '', n);   // departure: goes to the runway
    }
    case 'hp': return viaTail.test(val('hp'));
    case 'stand': return /^[A-Z]{0,2}\d{0,2}$/.test(val('stand'));
    case 'wind': {
      const p = windParts(val('wind'));
      if (p.v !== null) { if (p.v.length >= 6) return false; const g = p.v.slice(p.v.length - p.v.length % 3); return dirOk(g, n) }
      if (p.g !== null || p.dir === 'VRB') return true;
      const all = p.dir + p.spd; if (all.length >= 5) return dirOk('', n); return all.length < 3 ? dirOk(p.dir, n) : true;
    }
    case 'route': { const r = val('route'); if (isStr(r)) { const o = strParse(r); return o.h !== null ? o.h.length < 3 && dirOk(o.h, n) : true } return /^HDG\d{0,2}$/.test(r) ? dirOk(r.slice(3), n) : true }
    case 'time': { const t = val('time').length >= 4 ? '' : val('time'); return t.length === 0 ? n <= 2 : t.length === 1 ? (t !== '2' || n <= 3) : t.length === 2 ? n <= 5 : true }
    case 'qnh': { const q = val('qnh'), full = q.length >= (q[0] === '9' ? 3 : 4), x = full ? '' : q; return x === '' ? (n === 9 || n === 1) : x === '1' ? n === 0 : x === '10' ? n <= 6 : x === '9' ? n >= 3 : true }
    case 'tl': { const t = val('tl'), full = t.length >= (t[0] === '1' ? 3 : 2); return (full || t === '') ? n >= 1 : true }
    case 'sq': return n <= 7;
    case 'freq': { const r = freqNorm(val('freq')).length >= 6 ? '' : val('freq'); return freqPre(freqNorm(r + d)) }
    case 'cond': { const c = v.cond || {}; return c.last === 'd' && (c.d || []).length ? String(c.d[c.d.length - 1]).length < 3 : n <= 6 }
  }
  return true;
}
const DIG_HINT = { rwy: 'Dráha je 01 až 36.', wind: 'Směr větru je 000 až 360.', route: 'Kurz je 001 až 360.', time: 'Čas je 0000 až 2359.', qnh: 'QNH začíná 9 (930–999) nebo 10 (1000–1069).', tl: 'Převodní hladina nezačíná nulou.', freq: 'Frekvence je 118.000–136.975 (úvodní 1 není třeba).' };
// the slot a digit would go to (fields without digits pass it on)
function digTarget(f) { if (f.L[ACT.s] && f.L[ACT.s].dig) return ACT.s; return nextDig(f, ACT.s) }
function digit(f, k, d) {
  if (rtOn(f)) { if (/^\d$/.test(d)) rtType(f, d); return }
  { const j = digTarget(f); if (j >= 0 && /^\d$/.test(d) && !okDigit(f.v, f.L[j].k, d, j === ACT.s ? ACT.fresh : freshOf(f, j))) { HINT = DIG_HINT[f.L[j].k] || null; return } }
  if (!f.L[ACT.s].dig) { if (d === '/' || d === '-') return; const j = nextDig(f, ACT.s); if (j < 0) return; setSlot(f, j); k = f.L[j].k }
  const v = f.v, fresh = ACT.fresh; ACT.fresh = false;
  if (d === '-' && k !== 'tdp') return; if (d === '/' && k !== 'tdp' && k !== 'rvr') return;
  if (fresh && !['cld', 'cond', 'trend'].includes(k)) clearSlot(f, k);
  switch (k) {
    case 'time': if (v.time.length >= 4) v.time = ''; v.time += d; if (v.time.length === 4) adv(f); return;
    case 'rwy': if (ACT.r2) { if (!/^\d{2}/.test(String(v.rwy2 || '').split('/').pop())) v.rwy2 = (v.rwy2 || '') + d; return }
      if (/[LCR]$/.test(v.rwy) || v.rwy.length >= 2) v.rwy = ''; v.rwy += d; if (v.rwy.length === 2 && !isTaxi(f)) adv(f); return;
    case 'via': if (!viaDigit(f, d)) { const t = f.type === 'taxi' ? 'rwy' : 'stand', j = idxOf(f, t); if (j < 0) return; setSlot(f, j); digit(f, t, d) } return;
    case 'hp': if (v.hp.length < 4) v.hp += d; return;
    case 'trans': if (String(v.trans || '').length < 7) v.trans = (v.trans || '') + d; return;
    case 'stand': if (v.stand.length < 5) v.stand += d; return;
    case 'cond': { const c = v.cond;
      // after "mm" digits are the depth of that third, otherwise the runway condition code 0–6
      if (c.last === 'd' && c.d.length) { const x = c.d[c.d.length - 1]; if (x.length < 3) c.d[c.d.length - 1] = x + d; return }
      if (+d > 6) return; if (c.cc.length < 3) c.cc += d; c.last = 'cc'; return }
    case 'tl': { const n = () => v.tl[0] === '1' ? 3 : 2; if (v.tl.length >= n()) v.tl = ''; v.tl += d; if (v.tl.length === n()) adv(f); return }
    case 'wind': {
      const p = windParts(v.wind);
      if (p.v !== null) { if (p.v.length < 6) { v.wind += d; if (p.v.length + 1 === 6) adv(f) } return }
      if (p.g !== null) { if (p.g.length < 2) { v.wind += d; if (p.g.length + 1 === 2) adv(f) } return }
      if (p.dir === 'VRB') { if (p.spd.length < 2) { v.wind += d; if (p.spd.length + 1 === 2) adv(f) } return }
      const n = (p.dir + p.spd).length; if (n < 5) { v.wind += d; if (n + 1 === 5) adv(f) } return;
    }
    case 'vis': if (v.vis === 'CAVOK' || v.vis === '9999' || v.vis.length >= 4) v.vis = ''; v.vis += d; if (v.vis.length === 4) adv(f); return;
    case 'rvr': { const parts = v.rvr.split('/'), cur = parts[parts.length - 1]; if (d === '/') { if (cur && parts.length < 3) v.rvr += '/'; return } if (cur.length < 4) v.rvr += d; return }
    case 'cld': { const c = v.cld[v.cld.length - 1]; if (!c || c.t === 'NSC') { HINT = 'Nejdřív druh oblačnosti: FEW, SCT, BKN nebo OVC.'; return } if (fresh) c.h = ''; if (c.h.length < 5) c.h += d; return }
    case 'tdp': {
      const parts = v.tdp.split('/'), cur = parts[parts.length - 1], cd = cur.replace('-', '');
      if (d === '/') { if (parts.length === 1 && cd) v.tdp += '/'; return }
      if (d === '-') { if (cur === '') v.tdp += '-'; return }
      if (parts.length === 1 && cd.length === 2) { v.tdp += '/' + d; return }
      // one-digit values without a slash: no temperature above 45 (or below −40) and no dew point above the temperature
      if (cd.length === 1) {
        const cand = parseInt(cd + d, 10), neg = cur.startsWith('-');
        if (parts.length === 1 && cand > (neg ? 40 : 45)) { v.tdp += '/' + d; return }
        if (parts.length === 2) { const t = parseInt(parts[0], 10); if (neg ? cand > 40 : (!isNaN(t) && cand > t)) { adv(f); if (f.L[ACT.s].k !== 'tdp') digit(f, f.L[ACT.s].k, d); return } }
      }
      if (cd.length < 2) { v.tdp += d; if (parts.length === 2 && cd.length + 1 === 2) adv(f) } return;
    }
    case 'qnh': { const n = () => v.qnh[0] === '9' ? 3 : 4; if (v.qnh.length >= n()) v.qnh = ''; v.qnh += d; if (v.qnh.length === n()) adv(f); return }
    case 'trend': v.trend.push(d); return;
    case 'route': if (fresh || v.route === 'RWY HDG') v.route = '';
      // no SID / STAR starts with a digit: digits at an empty route are the altitude (departure) or the runway (arrival); the plan stays offered
      if (!v.route) { const t = idxOf(f, 'alt') >= 0 ? 'alt' : 'rwy', j = idxOf(f, t); if (j >= 0) { setSlot(f, j); digit(f, t, d) } return }
      if (isStr(v.route)) {
        const o = strParse(v.route);
        if (o.h !== null) { if (o.h.length < 3) { o.h += d; v.route = strMake(o); if (o.h.length === 3) adv(f) } }
        else if (o.p !== null) { if (o.p.length < 5) { o.p += d; v.route = strMake(o) } }
        else { adv(f); if (f.L[ACT.s].k !== 'route') digit(f, f.L[ACT.s].k, d) }   // "continue straight ahead, climb 5000"
        return;
      }
      if (isDct(v.route)) { const p = v.route.slice(4); if (p.length < 7) v.route = 'DCT ' + p + d; return }
      if (/^HDG\d{0,2}$/.test(v.route)) { v.route += d; if (v.route.length === 6) adv(f); return }
      if (v.route.length < 9) v.route += d; return;
    case 'alt': { if (fresh) v.alt = ''; const fl = v.alt.startsWith('FL'), n = v.alt.replace('FL', ''); if (n.length < (fl ? 3 : 5)) { v.alt += d; const m = n + d;
      // 5000 → done; 1000 / 1500 can still become 10000 / 15000 ft: the fifth digit or Další ›
      if (!fl && ((m.length === 4 && m[0] !== '1') || m.length === 5)) adv(f) } return }
    case 'sq': if (+d > 7) return; if (v.sq.length >= 4) v.sq = ''; v.sq += d; if (v.sq.length === 4) adv(f); return;
    case 'freq': if (freqNorm(v.freq).length >= 6) v.freq = ''; v.freq += d; return;
  }
}
function token(f, k, val) {
  const v = f.v, fresh = ACT.fresh; ACT.fresh = false;
  if (APP_BASE.includes(val)) {
    const p = appParts(v.app); v.app = appStr(p.b === val ? p : { b: val, x: '', c: false });
    // approach first ("ILS approach, runway 24"): stay for the runway when it is still empty
    const r = idxOf(f, 'rwy'), a = idxOf(f, 'app');
    if (r >= 0 && !hasVal(f, r) && a >= 0 && a >= ACT.s && a < r) { setSlot(f, r); return }
    completeK(f, 'app'); return;
  }
  if (val === 'Z' || val === 'Y' || val === 'X' || val === 'CAT II') {
    const p = appParts(v.app);
    if (val === 'CAT II') { if (!p.b) p.b = 'ILS'; p.c = !p.c } else { if (!p.b) { HINT = 'Nejdřív typ přiblížení, pak varianta.'; return } p.x = p.x === val ? '' : val }
    v.app = appStr(p); return;
  }
  if ((val === 'L' || val === 'C' || val === 'R') && ACT.r2 && k === 'rwy') {
    const a = String(v.rwy2 || '').split('/'), c = a.pop(); if (!/^\d{2}/.test(c)) { HINT = 'Nejdřív číslo dráhy, pak L, C nebo R.'; return }
    a.push(c.slice(0, 2) + (c[2] === val ? '' : val)); v.rwy2 = a.join('/'); return }
  if (val === '+ RWY') {
    if (!/^\d{2}[LCR]?$/.test(v.rwy || '')) { focusK(f, 'rwy'); HINT = 'Nejdřív dráha, pak + RWY.'; return }
    const x = rwyX(v.rwy2); if (x.split('/').filter(Boolean).length >= 2) { HINT = 'Nejvýš tři dráhy. Opravíte je ⌫.'; return }
    focusK(f, 'rwy'); v.rwy2 = x ? x + '/' : ''; ACT.r2 = true; ACT.fresh = false; return }
  if (val === 'L' || val === 'C' || val === 'R') {
    if (/^\d{2}$/.test(v.rwy)) v.rwy += val; else if (/^\d{2}[LCR]$/.test(v.rwy)) v.rwy = v.rwy.slice(0, 2) + val;
    else { focusK(f, 'rwy'); HINT = 'Nejdřív číslo dráhy, pak L, C nebo R.'; return }
    if (k === 'rwy') adv(f); return;
  }
  if (val === 'FL') { const n = (fresh ? '' : v.alt.replace('FL', '')).slice(0, 3); v.alt = v.alt.startsWith('FL') && !fresh ? n : 'FL' + n; return }
  if (val === 'STRAIGHT') { v.route = 'STRAIGHT'; return }
  if (val === 'PASSING' || val === 'LEFT' || val === 'RIGHT') { const o = isStr(v.route) && !fresh ? strParse(v.route) : strParse(''); if (val === 'PASSING') { if (o.p === null) o.p = '' } else o.t = val === 'LEFT' ? 'L' : 'R'; v.route = strMake(o); return }
  if (val === 'HDG') { if (isStr(v.route) && !fresh) { const o = strParse(v.route); if (o.h === null) o.h = ''; v.route = strMake(o) } else v.route = 'HDG'; return }
  if (val === 'SID') { v.route = ''; return }
  if (val === 'DCT') { v.route = 'DCT '; HINT = 'Bod, na který vás pošlou: písmena a číslice (W W 6 7 3).'; return }
  if (isTaxi(f)) { rtEnd(f); taxiToken(f, k, val); return }
  if (f.type !== 'atis') return;
  const inTrend = k === 'trend';
  switch (val) {
    case 'STAV RWY': focusK(f, 'cond'); return;
    case 'RVR': if (focusK(f, 'rvr')) ACT.fresh = hasVal(f, ACT.s); return;
    case 'JEVY': if (focusK(f, 'wx')) ACT.fresh = hasVal(f, ACT.s); return;
    case 'VRB': v.wind = 'VRB'; focusK(f, 'wind'); return;
    case 'G': case 'V': { const p = windParts(v.wind); if (!p.spd || p.v !== null || (val === 'G' && p.g !== null)) { focusK(f, 'wind'); if (!p.spd) HINT = 'Nejdřív směr a rychlost větru.'; return } v.wind += val; focusK(f, 'wind'); return }
    case 'CAVOK': v.vis = 'CAVOK'; v.cld = []; v.rvr = ''; v.wx = []; completeK(f, 'vis'); return;
    case '9999': v.vis = '9999'; completeK(f, 'vis'); return;
    case 'NOSIG': v.trend = ['NOSIG']; completeK(f, 'trend'); return;
    case 'TEMPO': case 'BECMG': v.trend = [val]; focusK(f, 'trend'); return;
    case 'NSC': if (inTrend) { v.trend.push('NSC'); return } v.cld = [{ t: 'NSC', h: '', x: '' }]; if (v.vis === 'CAVOK') v.vis = ''; completeK(f, 'cld'); return;
    case 'CB': case 'TCU': { if (inTrend) { v.trend.push(val); return } const c = v.cld[v.cld.length - 1]; if (c && c.t !== 'NSC') c.x = c.x === val ? '' : val; else HINT = 'CB a TCU patří za vrstvu oblačnosti.'; return }
    default:
      if (!CT.includes(val)) return;
      if (inTrend) { v.trend.push(val); return }
      if (k !== 'cld' ? v.cld.length > 0 && v.vis !== 'CAVOK' : fresh) v.cld = [];
      v.cld = v.cld.filter(c => c.t !== 'NSC'); if (v.vis === 'CAVOK') v.vis = ''; v.cld.push({ t: val, h: '', x: '' }); focusK(f, 'cld');
  }
}

// trend keypad: TEMPO / BECMG start a group, the rest is pushed as typed (fmtTrend reads it)
function trendKey(f, val) {
  const v = f.v; ACT.fresh = false; focusK(f, 'trend');
  if (val === 'NOSIG') { v.trend = ['NOSIG']; completeK(f, 'trend'); return }
  if (val === 'TEMPO' || val === 'BECMG') { if (!v.trend.length || v.trend[0] === 'NOSIG') v.trend = [val]; else v.trend.push(val); return }
  if (v.trend[0] === 'NOSIG') v.trend = [];
  if (val === 'G') {
    let n = 0, j = v.trend.length - 1; while (j >= 0 && /^\d$/.test(v.trend[j])) { n++; j-- }
    if (!(n >= 5 || (v.trend[j] === 'VRB' && n >= 1))) { HINT = 'Poryvy patří za vítr: nejdřív směr a rychlost (2 5 0 1 7), pak G.'; return }
  }
  v.trend.push(val);
}

// ---------- DOM ----------
const domId = (o, key) => 'atf-' + String(o.ofpId).replace(/[^A-Za-z0-9]/g, '_') + '-' + key;
function ctxOf(oid, key) {
  const o = API.ofpOf(oid); if (!o || o.closed || o.void) return null;
  const st = load(o, key); return { o, key, type: FIELDS[key].type, v: st.v, st, prev: st.prev, L: slotsOf(FIELDS[key].type) };
}
// ATIS: a really long press on a box marks it lightly (what matters most on this broadcast, e.g. the wind); again unmarks.
// Kept per field of the flight (h_atisDep = "wind,cond"), so a new ATIS letter keeps it; the line to the OFP does not change.
const HOLD_MS = 1200;
const hiOf = (o, key) => String(API.ofpVal(o, 'h_' + key) || '').split(',').filter(Boolean);
function hiToggle(oid, key, k) {
  const o = API.ofpOf(oid); if (!o || o.closed || o.void) return; const a = hiOf(o, key), j = a.indexOf(k);
  if (j >= 0) a.splice(j, 1); else a.push(k); API.ofpSet(oid, 'h_' + key, a.join(',')); refreshField(oid, key) }
function slotHTML(f, i, s) {
  const on = !!(ACT && ACT.oid === f.o.ofpId && ACT.key === f.key && ACT.s === i), val = s.k === 'rwy' ? rwyText(f.v, on) : f.type === 'atis' && PER.includes(s.k) ? perText(f.v, s.k, on) : fmtSlot(s.k, f.v[s.k], on);
  const g = !val && s.ghost ? ghostVal(f, s.k) : '';
  const wrap = s.k === 'via' || s.k === 'trend' ? ' svwrap' : '';
  let inner = val ? `<span class="sv${wrap}">${esc(val)}</span>` : g ? `<span><span class="gh">${esc(fmtSlot(s.k, g, false))}</span><span class="gtag">${GHOST_TAG[s.ghost][0]}</span></span>` : `<span class="pl">${esc(s.ph)}</span>`;
  if (!val && s.k === 'cld' && f.v.vis === 'CAVOK') inner = '<span class="sv dim">v CAVOK</span>';
  // a named route is one rounded mark in the field (tap it to change the name), not letters that could be taxiways
  if (s.k === 'via' && Array.isArray(f.v.via) && f.v.via.some(isNamed)) {
    const ed = on && ACT.nm ? ACT.nm.i : -1;
    inner = `<span class="sv${wrap}">` + viaSegs(f.v.via).map(g => {
      if (g.i == null) return esc(g.t);
      const p = rtParse(f.v.via[g.i]), cur = g.i === ed, nm = p.n ? esc(p.n) : (cur ? '' : '?');
      const w = (cur ? nm + '<span class="rt-caret"></span>' : nm);
      return `<span class="rt${cur ? ' on' : ''}" data-ak-rt="${g.i}">${rtMark(f.v.via[g.i])}${p.f === 'L' ? w + ' LINE' : 'ROUTE ' + w}</span>`;
    }).join(', ') + '</span>';
  }
  const last = f.type === 'atis' && f.prev && f.prev.length ? f.prev[f.prev.length - 1] : null;
  const same = !!(last && val && s.k !== 'info' && last.info !== f.v.info && last.v && JSON.stringify(last.v[s.k]) === JSON.stringify(f.v[s.k]));
  if (same) inner = `<span><span class="sv${wrap}">${esc(val)}</span><span class="gtag">= ${esc(last.info)}</span></span>`;
  const hl = f.type === 'atis' && hiOf(f.o, f.key).includes(s.k);
  return `<button type="button" class="ak-slot${s.w ? ' wide' : ''}${g ? ' ghost' : ''}${same ? ' carry' : ''}${hl ? ' hl' : ''}${on ? ' on' : ''}${on && ACT.fresh ? ' fresh' : ''}" data-ak-slot="${i}" data-ak-f="${f.key}" data-ak-o="${esc(f.o.ofpId)}" aria-pressed="${on}"><span class="sl">${esc(s.l)}</span>${inner}</button>`;
}
function slotsHTML(f) {
  const show = (s, i) => !s.skip || s.vis || hasVal(f, i) || (ACT && ACT.oid === f.o.ofpId && ACT.key === f.key && ACT.s === i);
  const out = f.L.map((s, i) => show(s, i) ? slotHTML(f, i, s) : '');
  // ATIS: the broadcast time is not a box in the row – it sits in the heading next to the airport (timeHTML)
  if (f.type === 'atis') { const i = f.L.findIndex(s => s.k === 'time'); if (i >= 0) out[i] = '' }
  return out.join('');
}
// "ATIS DEP EGGW  ČAS 1400" – the time box in the heading, small; tapping it opens the keypad on the time
function timeHTML(f) {
  if (f.type !== 'atis') return ''; const i = f.L.findIndex(s => s.k === 'time'); if (i < 0) return '';
  return slotHTML(f, i, f.L[i]).replace('class="ak-slot', 'class="ak-slot mini hdr');
}
// the line that goes to the OFP – no label, a thin line above it parts it from the boxes and notes (empty: nothing shown)
// …and under it the flight notes assigned to this field in the notes window (✎ time text)
const fnHTML = (o, key) => (API.fnAt ? API.fnAt(o, key) : []).map(x => `<span class="atf-fn">✎ ${esc(x)}</span>`).join('');
function outHTML(f) { const line = f.st.text; return (line ? `<span class="mono">${esc(line)}</span>` : '') + fnHTML(f.o, f.key) }
function remsHTML(f) {
  const r = userCfg().rem; if (!r.length) return '';
  return '<span class="label">Rychle do poznámky</span>' + r.map(x => `<button type="button" class="ak-rem" data-ak-rem="${esc(x)}" data-ak-f="${f.key}" data-ak-o="${esc(f.o.ofpId)}">${esc(x.replace(/_/g, '…'))}</button>`).join('');
}
// earlier ATIS of this flight (a new letter keeps the values; the old line stays here)
function prevHTML(f) {
  if (f.type !== 'atis' || !f.prev || !f.prev.length) return '';
  return '<span class="label">Předchozí</span>' + f.prev.slice(-2).reverse().map(p => `<span class="mono">${esc(p.line)}</span>`).join('');
}
// the field inside the OFP view; locked (closed / voided) OFPs show only the stored line
function field(o, key, locked) {
  const F0 = FIELDS[key]; if (!F0) return '';
  const apt = aptOf(o, key), id = domId(o, key);
  const live = !(locked || o.closed || o.void), st0 = live && F0.type === 'atis' ? load(o, key) : null;
  const tm = st0 ? `<span class="atf-tm" id="${id}-tm">${timeHTML({ o, key, type: F0.type, v: st0.v, st: st0, prev: st0.prev, L: slotsOf(F0.type) })}</span>` : '';
  const head = `<div class="atf-h"><span class="label">${esc(F0.title)}</span><span class="mono muted">${esc(apt)}${F0.type === 'clr' && o.des ? ' → ' + esc(o.des) : ''}</span>${tm}${F0.type === 'atis' && !(locked || o.closed || o.void) ? `<span class="sp"></span><button type="button" class="btn sm" data-ak-new="${key}" data-ak-o="${esc(o.ofpId)}">Nový ATIS</button>` : ''}</div>`;
  if (locked || o.closed || o.void) return `<div class="atf">${head}<p class="mono atf-ro">${esc(API.ofpVal(o, key) || '–')}</p>${fnHTML(o, key) ? `<div class="atf-out">${fnHTML(o, key)}</div>` : ''}</div>`;
  const st = load(o, key), f = { o, key, type: F0.type, v: st.v, st, prev: st.prev, L: slotsOf(F0.type) };
  // a line stored by an older version (wind 030/04) is written again in today's form while the flight is open
  if (st.saved) { const ln = lineOf(F0.type, st.v, (st.note || '').trim()); if (ln !== st.text) { save(o, key, st, true); st.text = ln } }
  return `<div class="atf" id="${id}">${head}
    <div class="ak-slots" id="${id}-sl" role="group" aria-label="${esc(F0.title)}">${slotsHTML(f)}</div>
    ${F0.type === 'atis' || (st.note || '').trim() ? `<div class="atf-note" data-keep><input type="text" id="${id}-nt" data-ak-note="${key}" data-ak-o="${esc(o.ofpId)}" value="${esc(st.note)}" placeholder="Poznámka klávesnicí iPadu" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Poznámka ${esc(F0.title)}"></div>` : ''}
    ${F0.type === 'atis' ? `<div class="ak-rems" id="${id}-rm">${remsHTML(f)}</div>` : ''}
    <div class="atf-out" id="${id}-out">${outHTML(f)}</div>
    ${isTaxi(f) ? `<div class="rt-ask-w" id="${id}-ra">${rtAskHTML(f)}</div>` : ''}
    ${F0.type === 'atis' ? `<div class="atf-prev" id="${id}-pv">${prevHTML(f)}</div>` : ''}</div>`;
}
function refreshField(oid, key) {
  const f = ctxOf(oid, key); if (!f) return; const id = domId(f.o, key);
  const sl = document.getElementById(id + '-sl'); if (sl) sl.innerHTML = slotsHTML(f);
  const tm = document.getElementById(id + '-tm'); if (tm) tm.innerHTML = timeHTML(f);
  const out = document.getElementById(id + '-out'); if (out) out.innerHTML = outHTML(f);
  const pv = document.getElementById(id + '-pv'); if (pv) pv.innerHTML = prevHTML(f);
  const ra = document.getElementById(id + '-ra'); if (ra) ra.innerHTML = rtAskHTML(f);
  const nt = document.getElementById(id + '-nt'); if (nt && document.activeElement !== nt && nt.value !== f.st.note) nt.value = f.st.note;
}

// keypad blocks: [label, caption, (unused), spans two columns]
const RWY_TOK = [['ILS', ''], ['RNP', ''], ['LOC', 'localizer'], ['VOR', ''], ['NDB', ''], ['VISUAL', 'visual'], ['CIRCL', 'circling'], ['CAT II', 'ILS CAT II'],
  ['Z', 'varianta'], ['Y', 'varianta'], ['X', 'varianta'], null, ['L', 'left'], ['C', 'centre'], ['R', 'right']];
// ATIS: more runways in use – RWY 24/30. The first one is ours (taxi, STAR and ATIS ARR take it), + RWY adds another (two at most).
const rwyX = s => String(s || '').split('/').filter(x => /^\d{2}[LCR]?$/.test(x)).join('/');
const rwyText = (v, live) => { const x = live && ACT && ACT.r2 ? String(v.rwy2 || '') : rwyX(v.rwy2); return (v.rwy || '') + (live && ACT && ACT.r2 ? '/' + x : x ? '/' + x : '') };
function r2End(f) { if (!ACT || !ACT.r2) return; ACT.r2 = false; f.v.rwy2 = rwyX(f.v.rwy2) }
// Wind and runway condition can differ per runway (parallel runways): with more runways in use the keypad has a
// runway switch above it. The first runway keeps its values in the usual place (v.wind, v.cond – what everything else
// reads); the others in v.per['30L'] = { wind, cond }.
const PER = ['wind', 'cond'];
const rwyList = v => [v.rwy].concat(rwyX(v.rwy2).split('/')).filter(x => /^\d{2}[LCR]?$/.test(x || ''));
const condHas = c => !!(c && (c.cc || (c.s || []).length || (c.p || []).length || (c.d || []).length));
function perHas(v, k) { return rwyList(v).slice(1).some(r => { const x = ((v.per || {})[r] || {})[k]; return k === 'cond' ? condHas(x) : !!x }) }
// one wind for the airport stays as it is; a runway condition says its runway as soon as more runways are in use
function perText(v, k, live, out) {
  const t = x => x == null ? '' : fmtSlot(k, x, live, out), main = t(v[k]), rws = rwyList(v);
  if (rws.length < 2) return main;
  const ex = rws.slice(1).map(r => { const x = t(((v.per || {})[r] || {})[k]); return x ? r + ': ' + x : '' }).filter(Boolean);
  if (!ex.length && !(k === 'cond' && main)) return main;
  return [main ? rws[0] + ': ' + main : ''].concat(ex).filter(Boolean).join(' / ') }
// while another runway is chosen, its value stands in the usual place, so every key works as usual; put back after
function perSwap(f) {
  if (!ACT || !ACT.rw || f.type !== 'atis') return null; const s = f.L[ACT.s], k = s && s.k;
  if (!PER.includes(k) || !rwyList(f.v).slice(1).includes(ACT.rw)) return null;
  const per = f.v.per || (f.v.per = {}), e = per[ACT.rw] || (per[ACT.rw] = {}); if (e[k] == null) e[k] = k === 'cond' ? noCond() : '';
  const main = f.v[k]; f.v[k] = e[k]; return () => { e[k] = f.v[k]; f.v[k] = main } }
// rows follow the ATIS: wind + visibility, cloud, the rest of the cloud + the keys that open another keypad (outlined, with an arrow –
// they do not write a value themselves), the trend at the end
const MET_TOK = [['VRB', 'proměnlivý'], ['G', 'gusting'], ['V', 'směr od–do', '220V280'], ['CAVOK', ''], ['9999', '10 km +'],
  ['FEW', 'few'], ['SCT', 'scattered'], ['BKN', 'broken'], ['OVC', 'overcast'], ['NSC', 'no sig. cloud'],
  ['CB', ''], ['TCU', ''], ['VV', 'vert. vis'], ['RVR', 'runway vis. ›', null, 0, 'nav'], ['JEVY', 'déšť, mlha… ›', null, 0, 'nav'],
  ['TEMPO', ''], ['BECMG', ''], ['NOSIG', ''], ['STAV RWY', 'kontaminace · RWYCC ›', null, 1, 'nav']];
const WX_TOK = [['−', 'light'], ['+', 'heavy'], ['VC', 'vicinity'], ['SH', 'showers'], ['TS', 'thunderstorm'], ['RA', 'rain'], ['SN', 'snow'], ['DZ', 'drizzle'], ['FZ', 'freezing'], ['GR', 'hail'], ['BR', 'mist'], ['FG', 'fog'], ['HZ', 'haze'], ['PL', 'ice pellets'], null];
const CLD_ROW = [['FEW', 'few'], ['SCT', 'scattered'], ['BKN', 'broken'], ['OVC', 'overcast'], ['NSC', 'no sig. cloud']];
// trend: wind first (VRB, G), then visibility, weather and cloud – TEMPO / BECMG / NOSIG sit in the chips above
const TREND_TOK = [['VRB', 'proměnlivý'], ['G', 'gusting'], ['CAVOK', ''], ['9999', '10 km +'], ['NSW', 'no sig. wx'],
  ['−', 'light'], ['+', 'heavy'], ['VC', 'vicinity'], ['SH', 'showers'], ['TS', 'thunderstorm'],
  ['RA', 'rain'], ['SN', 'snow'], ['DZ', 'drizzle'], ['FZ', 'freezing'], ['GR', 'hail'],
  ['BR', 'mist'], ['FG', 'fog'], ['HZ', 'haze'], ['TCU', ''], ['NSC', 'no sig. cloud'],
  ['FEW', 'few'], ['SCT', 'scattered'], ['BKN', 'broken'], ['OVC', 'overcast'], ['CB', '']];
const TURN_TOK = [['STRAIGHT', 'straight ahead', null, 1], ['PASSING', 'when passing', null, 1], ['LEFT', 'turn left'], ['RIGHT', 'turn right'], ['HDG', 'heading'], ['SID', 'zpět na písmena']];
const COND_TOK = [['DRY', 'dry'], ['WET', 'wet'], ['FROST', 'frost'], ['SLUSH', 'slush'], ['ST WATER', 'standing water'], ['DRY SNOW', 'dry snow'], ['WET SNOW', 'wet snow'], ['COMP SNOW', 'compacted snow'], ['ICE', 'ice'], ['WET ICE', 'wet ice'], null, null];
const COV_TOK = ['25', '50', '75', '100'];
// key groups: a thin coloured bar on top of the key and a legend above the keypad, so a key is found by its group;
// the group(s) the current box takes stay bright, the others are dimmed (still usable)
const GRP = { apr: 'přiblížení', var: 'varianta', side: 'strana dráhy', rwyc: 'stav dráhy', wind: 'vítr', vis: 'dohlednost', wx: 'jevy', cld: 'oblačnost', trend: 'vývoj',
  lvl: 'výška', lat: 'směr', spd: 'rychlost', com: 'spojení' };
const GOF = {}, AOF = {};
for (const [g, xs] of [['apr', ['ILS', 'RNP', 'LOC', 'VOR', 'NDB', 'VISUAL', 'CIRCL', 'CAT II']], ['var', ['Z', 'Y', 'X']], ['side', ['L', 'C', 'R']], ['rwyc', ['STAV RWY']],
  ['wind', ['VRB', 'G', 'V']], ['vis', ['CAVOK', '9999', 'RVR']], ['cld', ['FEW', 'SCT', 'BKN', 'OVC', 'NSC', 'CB', 'TCU', 'VV']], ['trend', ['TEMPO', 'BECMG', 'NOSIG']],
  ['wx', ['JEVY', 'NSW', '−', '+', 'VC', 'SH', 'TS', 'RA', 'SN', 'DZ', 'FZ', 'GR', 'BR', 'FG', 'HZ', 'PL']]]) xs.forEach(x => GOF[x] = g);
for (const [g, xs] of [['lvl', ['CLB', 'DES', 'FL', 'MAINT', 'EXPECT', 'CROSS']], ['lat', ['HDG', 'DCT', 'LEFT', 'RIGHT', 'HOLD', 'OWN NAV']], ['spd', ['SPD', 'M.']], ['com', ['FREQ', 'QNH', 'SQ']]]) xs.forEach(x => AOF[x] = g);
function grpOf(code) {
  const i = String(code).indexOf(':'); if (i < 0) return ''; const p = code.slice(0, i), t = code.slice(i + 1);
  if (p === 'rc' || p === 'rd' || p === 'rp') return 'rwyc'; if (p === 'wx') return 'wx'; if (p === 'at') return AOF[t] || ''; if (p === 'pm') return 'lvl'; if (p === 'tok' || p === 'tr') return GOF[t] || ''; return '';
}
// which groups belong to the box being typed (no entry = all of them)
// dimming only where it helps: approach and runway, and the number-only boxes (TL, T/Td, QNH); in wind, visibility,
// RVR, cloud and weather every METAR key stays bright (CAVOK right after the wind)
const REL = { atis: { app: ['apr', 'var'], rwy: ['side', 'rwyc'], tl: [], tdp: [], qnh: [] }, star: { app: ['apr', 'var'], rwy: ['side'] } };
function paintGroups(d, rel) {
  // STAV RWY is a way to the runway condition, never dimmed: a dimmed key that still works only confuses
  if (rel) rel = rel.concat('rwyc');
  const keys = [...d.querySelectorAll('#ak-ctx .ak-key')], gs = [];
  for (const b of keys) { const g = b.dataset.g; if (!g) continue; if (!gs.includes(g)) gs.push(g); if (rel && !rel.includes(g)) b.classList.add('fade') }
  const lg = d.querySelector('#ak-legend'); if (!lg) return;
  lg.innerHTML = gs.length > 1 || (gs.length && rel) ? gs.map(g => `<span class="ak-lg g-${g}${rel && !rel.includes(g) ? ' fade' : ''}">${GRP[g]}</span>`).join('') : '';
  lg.hidden = !lg.innerHTML;
}
// label and sub-label shrink to the key width (--n / --m = number of characters), so no text ever spills out of a key
function keyBtn(code, label, cls, small, dis) {
  const n = Math.max(1, String(label).replace(/<[^>]*>/g, '').length), m = small ? String(small).length : 0, g = grpOf(code);
  return `<button type="button" class="ak-key${cls ? ' ' + cls : ''}${g ? ' g-' + g : ''}"${g ? ` data-g="${g}"` : ''} data-ak="${esc(code)}" style="--n:${n}${m ? ';--m:' + m : ''}"${dis ? ' disabled' : ''}><span class="kl">${label}</span>${small ? `<small>${esc(small)}</small>` : ''}</button>`
}
// a lit key shows what is set now (G = the wind has gusts), not which keys belong to the field
// x = [code, caption, label shown instead of the code, wide, class]
function grid(list, ON, prefix) { return list.map(x => { if (!x) return '<span></span>'; const lb = x[2] || x[0]; return keyBtn((prefix || 'tok:') + x[0], esc(lb), 't' + (ON && ON.has(x[0]) ? ' on' : '') + (x[3] ? ' s2' : '') + (x[4] ? ' ' + x[4] : '') + (lb.length > 5 ? ' sm' : ''), x[1]) }).join('') }
function onSet(f, k, kind) {
  const v = f.v, S = new Set();
  if (kind === 'rwy') { const p = appParts(v.app); if (p.b) S.add(p.b); if (p.x) S.add(p.x); if (p.c) S.add('CAT II');
    const m = /^\d{2}([LCR])$/.exec(ACT && ACT.r2 ? String(v.rwy2 || '').split('/').pop() : (v.rwy || '')); if (m) S.add(m[1]); if (ACT && ACT.r2) S.add('+ RWY') }
  if (kind === 'met' || kind === 'wx') {
    if (v.wind) { const w = windParts(v.wind); if (w.dir === 'VRB') S.add('VRB'); if (w.g !== null) S.add('G'); if (w.v !== null) S.add('V') }
    if (v.vis === 'CAVOK' || v.vis === '9999') S.add(v.vis);
    const c = v.cld[v.cld.length - 1]; if (c) { S.add(c.t); if (c.x) S.add(c.x) }
    if (TREND_KW.includes(v.trend[0])) S.add(v.trend[0]);
    if (kind === 'wx') for (const a of v.wx) S.add(a);
  }
  if (kind === 'cond') for (const x of v.cond.s) S.add(x);
  if (kind === 'trend') { const t = v.trend; let j = t.length - 1; while (j >= 0 && !TREND_KW.includes(t[j])) S.add(t[j--]); if (j >= 0) S.add(t[j]) }
  if (kind === 'turn' && isStr(v.route)) { const o = strParse(v.route); S.add('STRAIGHT'); if (o.p !== null) S.add('PASSING'); if (o.t) S.add(o.t === 'L' ? 'LEFT' : 'RIGHT'); if (o.h !== null) S.add('HDG') }
  return S;
}
function ctxKind(f, k) {
  if (isTaxi(f)) return 'taxi';
  if (f.type === 'atis') { if (k === 'info') return 'abc'; if (k === 'app' || k === 'rwy' || k === 'tl') return 'rwy'; if (k === 'cond') return 'cond'; if (k === 'trend') return 'trend'; if (k === 'wx') return 'wx'; if (k === 'time') return 'read'; return 'met' }
  if (k === 'route') return f.type === 'clr' && isStr(f.v.route) ? 'turn' : 'abc'; if (f.type === 'star' && (k === 'app' || k === 'rwy')) return 'rwy'; if (k === 'trans') return 'abc'; return 'read';
}
const chipLabel = (k, v) => k === 'rwy' ? 'RWY ' + v : k === 'tl' ? 'TL' + v : k === 'alt' ? fmtAlt(v) : k === 'freq' ? fmtFreq(v) : k === 'via' ? fmtVia(v) : k === 'stand' ? 'STAND ' + v : k === 'hp' ? 'HP ' + v : fmtRoute(v);
function dockEl() {
  let d = document.getElementById('akdock');
  if (!d) {
    d = document.createElement('div'); d.id = 'akdock'; d.className = 'ak-dock'; d.hidden = true;
    d.innerHTML = '<div class="ak-in"><button type="button" class="ak-x" data-ak="x" aria-label="Zavřít klávesnici" title="Zavřít klávesnici">×</button><div class="ak-top"><span class="ak-title" id="ak-title"></span><span class="ak-hint" id="ak-hint"></span><div class="ak-chips" id="ak-chips"></div></div><div class="ak-legend" id="ak-legend" hidden></div><div class="ak-grid"><div class="ak-ctx" id="ak-ctx"></div><div class="ak-dig" id="ak-dig"></div><div class="ak-act" id="ak-act"></div></div></div>';
    // sliding a finger over the keys must not scroll the page under the keypad (taps still work)
    d.addEventListener('touchmove', e => { if (e.cancelable) e.preventDefault() }, { passive: false });
    // a key is pressed when the finger lifts (pointerup); the browser's own tap after it must not go on – the keypad may be
    // gone by then (Hotovo) and the tap would land on what lies under it (the rail's Poznámka button)
    d.addEventListener('touchend', e => { if (e.cancelable && e.target.closest && e.target.closest('[data-ak]')) e.preventDefault() }, { passive: false });
    document.body.appendChild(d);
  }
  return d;
}
function padKeep() {
  const b = document.body, de = document.documentElement, need = () => Math.ceil(scrollY + innerHeight - (de.scrollHeight - (parseFloat(b.style.paddingBottom) || 0)));
  const n0 = need(); if (n0 <= 0) { b.style.paddingBottom = ''; return }   // measured before the space is changed (a read after it would already move the page)
  b.style.paddingBottom = n0 + 'px';
  const on = () => { const d = document.getElementById('akdock'); if (d && !d.hidden) { removeEventListener('scroll', on); return }
    const n = need(); if (n <= 0) { b.style.paddingBottom = ''; removeEventListener('scroll', on) } else b.style.paddingBottom = n + 'px' };
  addEventListener('scroll', on, { passive: true });
}
function hideDock() { const d = document.getElementById('akdock'); if (d && !d.hidden) { d.hidden = true; padKeep(); d.classList.remove('over-sheet'); document.querySelectorAll('#sheet .sheet-body').forEach(b => { b.style.paddingBottom = '' }) } VIS = null }
const letters = (code, on) => Object.keys(PHON).map(x => keyBtn(code + x, x, 't' + (on === x ? ' on' : ''), PHON[x])).join('');
function renderDock() {
  if (ACT && ACT.mode === 'atc') { renderAtc(); return }
  if (ACT && ACT.mode === 'num') { renderNum(); return }
  const f = ACT && ctxOf(ACT.oid, ACT.key);
  const sheetOpen = !!document.querySelector('#sheet:not([hidden])');
  if (!f || !document.getElementById(domId(f.o, f.key)) || sheetOpen) { if (!f || !document.getElementById(domId(f.o, f.key))) ACT = null; hideDock(); return }
  if (ACT.mode === 'note') { renderNote(f); return }
  if (ACT.s < 0 || ACT.s >= f.L.length) ACT.s = 0;
  const un = perSwap(f); try {
  const s = f.L[ACT.s], k = s.k, d = dockEl(), kind = ctxKind(f, k), ON = onSet(f, k, kind);
  const RWS = f.type === 'atis' && PER.includes(k) ? rwyList(f.v) : [], RW = RWS.length > 1 ? (ACT.rw || RWS[0]) : '';
  d.querySelector('#ak-title').textContent = FIELDS[f.key].title + ' · ' + s.l + (RW ? ' · RWY ' + RW : '');
  const hint = d.querySelector('#ak-hint'); hint.textContent = HINT || s.h || ''; hint.classList.toggle('warn', !!HINT);
  let ch = ''; const g = s.ghost ? ghostVal(f, k) : '';
  if (g && f.v[k] !== g) ch += `<button type="button" class="ak-chip ok" data-ak="gh:">✓ ${esc(fmtSlot(k, g, false))}<small>${GHOST_TAG[s.ghost][1]}</small></button>`;
  const fx = fixVal(f, k);
  if (fx && !isHdg(f.v[k]) && !isDct(f.v[k]) && !String(f.v[k] || '').startsWith(fx)) ch += `<button type="button" class="ak-chip pre" data-ak="pre:${esc(fx)}">${esc(fx)}…<small>bod z OFP</small></button>`;
  { const r = taxiRwy(f, k); if (r) ch += ['L', 'C', 'R'].map(x => `<button type="button" class="ak-chip${r.s === x ? ' on' : ''}" data-ak="side:${x}">RWY ${r.b}${x}<small>${x === 'L' ? 'left' : x === 'C' ? 'centre' : 'right'}</small></button>`).join('') }
  if (kind === 'trend') ch += TREND_KW.map(x => `<button type="button" class="ak-chip${ON.has(x) ? ' on' : ''}" data-ak="tr:${x}">${x}</button>`).join('');
  if ((['rwy', 'tl', 'route', 'alt', 'freq', 'stand', 'hp'].includes(k) || (k === 'via' && !f.v.via.length)) && !(f.type === 'clr' && k === 'rwy')) {
    const hs = history(f, k).filter(x => x !== g);
    if (hs.length) ch += `<span class="ak-cl">Dříve na ${esc(aptOf(f.o, f.key))}:</span>` + hs.map(x => `<button type="button" class="ak-chip" data-ak="${Array.isArray(x) ? 'chipj:' + esc(JSON.stringify(x)) : 'chip:' + esc(x)}">${esc(chipLabel(k, x))}</button>`).join('');
  }
  if (RW) ch = '<span class="ak-cl">Pro dráhu:</span>' + RWS.map(r => `<button type="button" class="ak-chip${r === RW ? '' : ' q'}" aria-pressed="${r === RW}" data-ak="rw:${esc(r)}">RWY ${esc(r)}</button>`).join('') + ch;
  if (ACT.newAtis && f.type === 'atis') ch = `<button type="button" class="ak-chip pre" data-ak="clean:">Celý jiný<small>smazat hodnoty z ${esc(ACT.newAtis)}</small></button>` + ch;
  const NM = isTaxi(f) && k === 'via' && rtOn(f);
  if (isTaxi(f) && k === 'via') ch = rtChips(f, ch, NM);
  if (NM) d.querySelector('#ak-title').textContent = FIELDS[f.key].title + ' · NÁZEV TRASY';
  if (ACT.r2 && s.k === 'rwy') d.querySelector('#ak-title').textContent = FIELDS[f.key].title + ' · DALŠÍ DRÁHA';
  d.querySelector('#ak-chips').innerHTML = ch;
  const ctx = d.querySelector('#ak-ctx');
  if (kind === 'abc') {
    const r = f.v.route || '';
    const extra = k === 'route' ? [f.type === 'clr' ? keyBtn('tok:STRAIGHT', 'STRAIGHT', 't sm', 'straight ahead') : keyBtn('tok:DCT', 'DCT', 't kdct' + (isDct(r) ? ' on' : ''), 'direct to bod'), keyBtn('tok:HDG', 'HDG', 't' + (/^HDG/.test(r) ? ' on' : ''), 'kurz + číslo')] : ['<span></span>', '<span></span>'];
    ctx.className = 'ak-ctx abc'; ctx.innerHTML = letters('let:', k === 'info' ? f.v.info : null) + extra.join('');
  } else if (kind === 'taxi') {
    const dep = f.type === 'taxi';
    ctx.className = 'ak-ctx abc r5';
    // SPOJIT and EXIT sit next to the 0 (the − and / keys are not used for taxi), so they are not lost among the letters
    ctx.innerHTML = letters('let:', null) + keyBtn('tok:CROSS', 'CROSS', 't sm', 'cross') + keyBtn('tok:BKTRK', 'BKTRK', 't sm', 'backtrack')
      + keyBtn('tok:EXIT', 'EXIT', 't s2', 'exit 15') + (dep ? keyBtn('tok:HP', 'HP', 't s2' + (k === 'hp' ? ' on' : ''), 'holding point') : keyBtn('tok:STAND', 'STAND', 't s2' + (k === 'stand' ? ' on' : ''), 'stání'))
      + keyBtn('tok:HS', 'HOLD SHORT', 't s3', 'hold short of');
  }
  else if (kind === 'rwy') { ctx.className = 'ak-ctx c4'; const tk = f.type === 'atis' ? RWY_TOK.map(x => x || ['+ RWY', 'další dráha']) : RWY_TOK;
    ctx.innerHTML = grid(tk, ON) + (f.type === 'atis' ? keyBtn('tok:STAV RWY', 'STAV RWY', 't sm nav', 'kontaminace ›') : '<span></span>') }
  else if (kind === 'cond') { const c = (f.v && f.v.cond) || noCond(); ctx.className = 'ak-ctx c4 r4';
    ctx.innerHTML = grid(COND_TOK.slice(0, 10), ON, 'rc:') + keyBtn('rd:', 'mm', 't' + (c.last === 'd' ? ' on' : ''), 'hloubka + číslice') + '<span></span>'
      + COV_TOK.map(x => keyBtn('rp:' + x, x + ' %', 't' + ((c.p || []).includes(x) ? ' on' : ''), 'pokrytí')).join('') }
  else if (kind === 'turn') { ctx.className = 'ak-ctx c4'; ctx.innerHTML = grid(TURN_TOK, ON); if (!HINT) hint.textContent = 'Straight ahead: PASSING a výška, LEFT / RIGHT, HDG a tři číslice. Pak Další ›.' }
  else if (kind === 'met') { ctx.className = 'ak-ctx c5'; ctx.innerHTML = grid(MET_TOK, ON) }
  else if (kind === 'wx') { ctx.className = 'ak-ctx c5'; ctx.innerHTML = grid(WX_TOK, ON, 'wx:') + grid(CLD_ROW, ON) }
  else if (kind === 'trend') { ctx.className = 'ak-ctx c5 r5'; ctx.innerHTML = grid(TREND_TOK, ON, 'tr:') }
  else { ctx.className = 'ak-ctx read'; ctx.innerHTML = `<div class="ak-readout"><span class="sl">${esc(s.l)}</span><span class="rv">${esc(fmtSlot(k, f.v[k], true) || '–')}</span></div>` + (k === 'alt' ? `<div class="ak-rrow">${keyBtn('tok:FL', 'FL', 't' + (String(f.v.alt).startsWith('FL') ? ' on' : ''), 'flight level')}</div>` : '') }
  const tdp = k === 'tdp', slash = tdp || k === 'rvr', tj = digTarget(f);
  const ok = n => NM || (tj >= 0 && okDigit(f.v, f.L[tj].k, n, tj === ACT.s ? ACT.fresh : freshOf(f, tj)));
  d.querySelector('#ak-dig').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(n => keyBtn('d:' + n, n, '', null, !ok(n))).join('')
    + (kind === 'taxi' ? keyBtn('tok:SPOJIT', 'SPOJIT', 't join', 'T A → TA', NM) + keyBtn('d:0', '0', '', null, !ok('0')) + keyBtn('tok:RWY', 'RWY', 't' + (k === 'rwy' ? ' on' : ''), 'runway')
      : keyBtn('d:-', '−', '', null, !tdp) + keyBtn('d:0', '0', '', null, !ok('0')) + keyBtn('d:/', '/', '', null, !slash));
  // Další › says where it goes (the next box), so the order of the ATIS is visible on the key
  const nj = nextIdx(f);
  d.querySelector('#ak-act').innerHTML = keyBtn('bk', '⌫', 'bk', 'smazat') + keyBtn('next', 'Další ›', 't nx', nj >= 0 ? f.L[nj].l : 'zavřít') + keyBtn('done', 'Hotovo', 't okk');
  paintGroups(d, (REL[f.type] || {})[k]);
  const was = d.hidden; d.hidden = false;
  const vk = f.key + f.o.ofpId + '|' + ACT.s;   // taken now: the keypad may be closed before the frame
  requestAnimationFrame(() => { document.body.style.paddingBottom = (d.offsetHeight + 16) + 'px'; if (was || VIS !== vk) { VIS = vk; ensureVisible(domId(f.o, f.key)) } });
  } finally { if (un) un() }
}
// the note on the eTechLog keypad: letters, digits and a space (TWY _ CLSD puts the cursor where the taxiway goes)
// the frequency being typed right after FREQ in a note ("…, FREQ 133.3" → "133.3"), else null
const noteFreq = before => { const m = /(^|[ ,])FREQ ([\d.]*)$/.exec(before); return m ? m[2] : null };
function renderNote(f) {
  const d = dockEl(), note = f.st.note, pos = Math.max(0, Math.min(ACT.pos == null ? note.length : ACT.pos, note.length));
  d.querySelector('#ak-title').textContent = FIELDS[f.key].title + ' · POZNÁMKA';
  const hint = d.querySelector('#ak-hint'); hint.classList.remove('warn');
  hint.innerHTML = `<span class="ak-noteread">${esc(note.slice(0, pos))}<span class="ak-caret"></span>${esc(note.slice(pos))}</span>`;
  d.querySelector('#ak-chips').innerHTML = '';
  const ctx = d.querySelector('#ak-ctx'); ctx.className = 'ak-ctx abc';
  ctx.innerHTML = Object.keys(PHON).map(x => keyBtn('nt:' + x, x, 't', PHON[x])).join('') + keyBtn('nt:/', '/', 't') + keyBtn('nt:,', ',', 't');
  d.querySelector('#ak-dig').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(n => keyBtn('nt:' + n, n)).join('') + keyBtn('nt:-', '−') + keyBtn('nt:0', '0') + keyBtn('nt:.', '.');
  d.querySelector('#ak-act').innerHTML = keyBtn('bk', '⌫', 'bk', 'smazat') + keyBtn('nt: ', 'Mezera', 't nx') + keyBtn('done', 'Hotovo', 't okk');
  paintGroups(d, null);
  // right after FREQ: the frequency – digits lit, letters dimmed (still usable), the dot comes by itself after three digits
  if (noteFreq(note.slice(0, pos)) != null) {
    d.querySelectorAll('#ak-ctx [data-ak]').forEach(b => b.classList.add('dim'));
    d.querySelectorAll('#ak-dig [data-ak]').forEach(b => b.classList.add(/^nt:[\d.]$/.test(b.dataset.ak) ? 'go' : 'dim'));
    if (!HINT) hint.insertAdjacentHTML('beforeend', ' <small class="ak-fq">frekvence – tečka se doplní sama</small>');
  }
  const was = d.hidden; d.hidden = false;
  requestAnimationFrame(() => { document.body.style.paddingBottom = (d.offsetHeight + 16) + 'px'; if (was || VIS !== 'n' + f.key + f.o.ofpId) { VIS = 'n' + f.key + f.o.ofpId; ensureVisible(domId(f.o, f.key)) } });
}
function openNote(oid, key, tpl) {
  const f = ctxOf(oid, key); if (!f) return;
  let note = f.st.note.trim(), pos;
  if (tpl) { const pre = note ? note + ', ' : '', t = tpl.replace(/_/g, ''); pos = pre.length + tpl.indexOf('_'); note = pre + t } else pos = note.length;
  const prevAct = ACT && !(ACT.oid === oid && ACT.key === key) ? ACT : null;
  rtDrop(ACT);
  ACT = { oid, key, s: -1, fresh: false, mode: 'note', pos }; HINT = null;
  save(f.o, key, { v: f.v, note, prev: f.prev });
  leave(prevAct);
  refreshField(oid, key); renderDock();
}
function notePress(f, code) {
  let note = f.st.note, pos = Math.max(0, Math.min(ACT.pos == null ? note.length : ACT.pos, note.length));
  if (code === 'done') { note = note.replace(/ {2,}/g, ' ').replace(/ ,/g, ',').trim(); save(f.o, f.key, { v: f.v, note, prev: f.prev }); close(); return }
  if (code === 'bk') { if (pos > 0) { note = note.slice(0, pos - 1) + note.slice(pos); pos-- } }
  else if (code.startsWith('nt:')) {
    const ch = code.slice(3), fq = noteFreq(note.slice(0, pos));
    // frequency after FREQ: 1 3 3 3 5 5 → 133.355 (a typed dot is not doubled, at most 3 + 3 digits)
    // without the leading 1 as in the clearance: 2 0 5 3 → 120.53, 3 3 3 5 5 → 133.355, 1 2 1 5 → 121.5
    if (fq != null && /^[\d.]$/.test(ch)) { const dg = fq.replace(/\D/g, '');
      if (ch === '.') { if (fq.includes('.') || freqNorm(dg).length !== 3) { renderDock(); return } note = note.slice(0, pos) + '.' + note.slice(pos); pos++ }
      else { const n = freqNorm(dg + ch); if (n.length > 6 || !freqPre(n)) { renderDock(); return }
        const out = n.length > 3 ? n.slice(0, 3) + '.' + n.slice(3) : n, st = pos - fq.length; note = note.slice(0, st) + out + note.slice(pos); pos = st + out.length } }
    else { note = note.slice(0, pos) + ch + note.slice(pos); pos += ch.length } }
  ACT.pos = pos; save(f.o, f.key, { v: f.v, note, prev: f.prev }); refreshField(f.o.ofpId, f.key); renderDock();
}
function ensureVisible(id) {
  let el = document.getElementById(id); const d = document.getElementById('akdock'); if (!el || !d) return;
  // a phone: the keypad takes most of the screen – when the whole box does not fit above it, the box being typed must
  const lim = innerHeight - d.offsetHeight - 12, top = innerWidth <= 640 ? 80 : 130;
  const on = el.querySelector('.ak-slot.on'); if (on && el.getBoundingClientRect().height > lim - top) el = on;
  const r = el.getBoundingClientRect();
  let dy = 0; if (r.bottom > lim) dy = r.bottom - lim; if (r.top - dy < top) dy = r.top - top;
  if (Math.abs(dy) > 2) window.scrollBy({ top: dy, behavior: 'smooth' });
}
// the ATIS as it stood when its keypad was opened (complete, this letter) – what the letter archives if fields change before it
const BASE = {}, LAST_ED = {};
function open(oid, key, i) {
  rtDrop(ACT);
  const f = ctxOf(oid, key); if (!f) return;
  // taken when the keypad is opened after a pause (a new broadcast comes minutes later, not while the first one is being typed)
  if (f.type === 'atis') { const bk = oid + '|' + key, v = f.v; if (v.info && f.L.some((s, j) => s.k !== 'info' && hasVal(f, j)) && Date.now() - (LAST_ED[bk] || 0) > 120000) BASE[bk] = JSON.parse(JSON.stringify(v)) }
  const prev = ACT && ACT.oid === oid && ACT.key === key && ACT.mode !== 'atc' ? null : ACT;
  ACT = { oid, key, s: 0, fresh: false }; setSlot(f, i == null ? firstEmpty(f) : i); HINT = null;
  leave(prev);
  refreshField(oid, key); renderDock();
}
function close() { const p = ACT; rtDrop(p); ACT = null; HINT = null; hideDock(); leave(p) }
// the field the keypad leaves: an unfinished ATC instruction is written, the field shows its new state
function leave(p) { if (!p) return; if (p.mode === 'num') { numLeave(p); return } if (p.mode === 'atc') { atcCommit(p); atcRefresh(p) } else refreshField(p.oid, p.key) }
function press(code) {
  if (!ACT) return; HINT = null;
  // × closes the keypad; what is typed stays, only an ATC instruction not yet added is dropped
  if (code === 'x') { if (ACT.mode === 'atc') ACT.cur = ''; close(); return }
  if (ACT.mode === 'atc') { atcPress(code); return }
  if (ACT.mode === 'num') { numPress(code); return }
  const f = ctxOf(ACT.oid, ACT.key); if (!f) { close(); return }
  if (ACT.mode === 'note') { notePress(f, code); return }
  if (ACT.r2 && !(/^d:\d$/.test(code) || code === 'bk' || /^tok:[LCR]$/.test(code))) { r2End(f); save(f.o, f.key, { v: f.v, note: f.st.note, prev: f.prev }) }
  if (code.startsWith('rw:')) { const r = code.slice(3), rws = rwyList(f.v), k = f.L[ACT.s].k; ACT.rw = r && r !== rws[0] && rws.includes(r) ? r : null;
    const x = ACT.rw ? ((f.v.per || {})[ACT.rw] || {})[k] : f.v[k]; ACT.fresh = k !== 'cond' && !!x; refreshField(f.o.ofpId, f.key); renderDock(); return }
  if (code === 'done') { close(); return }
  if (code.startsWith('rts:')) { const [apt, name] = code.slice(4).split('|'); HINT = rtSaveKey(code.slice(4)) ? `${name} uložena do tras ${apt} – příště se nabídne po prvním písmenu.` : 'Uložit trasu jde po přihlášení.'; refreshField(f.o.ofpId, f.key); renderDock(); return }
  if (code === 'next') { if (rtOn(f)) { rtEnd(f); save(f.o, f.key, { v: f.v, note: f.st.note, prev: f.prev }) } const j = nextIdx(f); if (j < 0) { close(); return } setSlot(f, j); refreshField(f.o.ofpId, f.key); renderDock(); return }
  { const un = perSwap(f); try { apply(f, code) } finally { if (un) un() } }
  save(f.o, f.key, { v: f.v, note: f.st.note, prev: f.prev });
  refreshField(f.o.ofpId, f.key); renderDock();
}

// ---------- ATC instructions in flight: nav log notes on the same keypad, each one stamped with the UTC time ----------
// stored like the notes of 0.6.13 ("a · b · c" under w<i>_note), so the PDF and an older version show them unchanged
const NOTE_SEP = ' · ';
const ATC_W = ['CLB', 'DES', 'HDG', 'DCT', 'LEFT', 'RIGHT', 'SPD', 'FREQ', 'QNH', 'SQ', 'HOLD', 'EXPECT', 'MAINT', 'OWN NAV', 'CROSS', 'RATE', 'THEN'];
const ATC_TOK = [['CLB', 'climb'], ['DES', 'descend'], ['FL', 'flight level'], ['HDG', 'heading'], ['DCT', 'direct to', null, 0, 'kdct'],
  ['LEFT', 'turn left'], ['RIGHT', 'turn right'], ['SPD', 'speed kt'], ['M.', 'mach'], ['FREQ', 'contact', null, 0, 'kfreq'],
  ['QNH', ''], ['SQ', 'squawk'], ['HOLD', 'holding'], ['EXPECT', ''], ['MAINT', 'maintain']];
const nbId = (oid, key) => 'nb-' + String(oid).replace(/[^A-Za-z0-9]/g, '_') + '-' + key;
const atcParts = t => String(t || '').split(NOTE_SEP).map(x => x.trim()).filter(Boolean);
const utcHM = () => new Date().toISOString().slice(11, 16);
const spc = s => s && !s.endsWith(' ') ? s + ' ' : s;
// spacing as written on paper: CLB FL360, HDG 250, DCT WW673, FREQ 133.355 (dot after three digits), M.78
// one written form whatever the order of the keys: HDG LEFT 180 (also from LEFT HDG 180, HDG 180 LEFT), CLB FL360 (also from FL360 CLB)
const VERB_FL = ['CLB', 'DES', 'MAINT', 'EXPECT'];
function atcOrder(s) {
  const trail = / $/.test(s), w = s.trim().split(' ').filter(Boolean), LR = x => x === 'LEFT' || x === 'RIGHT', D = x => /^\d+$/.test(x || '');
  for (let k = 0; k < 4; k++) { let ch = false;
    for (let i = 0; i < w.length; i++) {
      if (LR(w[i]) && w[i + 1] === 'HDG') { w.splice(i, 2, 'HDG', w[i]); ch = true }
      else if (LR(w[i]) && D(w[i + 1]) && w[i + 2] === 'HDG') { w.splice(i, 3, 'HDG', w[i], w[i + 1]); ch = true }
      else if (w[i] === 'HDG' && D(w[i + 1]) && LR(w[i + 2])) { w.splice(i, 3, 'HDG', w[i + 2], w[i + 1]); ch = true }
      else if (/^FL\d*$/.test(w[i]) && (w[i + 1] === 'CLB' || w[i + 1] === 'DES') && !VERB_FL.includes(w[i - 1])) { w.splice(i, 2, w[i + 1], w[i]); ch = true }
    }
    if (!ch) break }
  return w.join(' ') + (trail && w.length ? ' ' : '');
}
function atcType(s, c) { const r = atcType0(s, c); return r === s ? r : atcOrder(r) }
function atcType0(s, c) {
  const lw = s.slice(s.lastIndexOf(' ') + 1), word = ATC_W.includes(lw) || / ?OWN NAV$/.test(s);
  if (c === ' ') return spc(s);
  // CLB right after DES (or DES after CLB) with nothing between = a slip corrected: the new word replaces the old one
  if (c === 'CLB' || c === 'DES') { const m = /(^| )(CLB|DES)( FL)? ?$/.exec(s); if (m) return s.slice(0, m.index) + m[1] + c + (m[3] || '') }
  // the same for the turn: HDG RIGHT → LEFT = HDG LEFT
  if (c === 'LEFT' || c === 'RIGHT') { const m = /(^| )(LEFT|RIGHT) ?$/.exec(s); if (m) return s.slice(0, m.index) + m[1] + c }
  if (c === 'FL' || c === 'M.' || ATC_W.includes(c)) return spc(s) + c;
  if (/^\d$/.test(c)) {
    const fm = /(^| )FREQ ?([\d.]*)$/.exec(s);
    if (fm) { const n = freqNorm(fm[2].replace('.', '') + c); if (!freqPre(n)) return s; return s.slice(0, s.length - fm[0].length) + fm[1] + 'FREQ ' + (n.length > 3 ? n.slice(0, 3) + '.' + n.slice(3) : n) }
    if (!s || s.endsWith(' ')) return s + c;
    if (/(FL|M\.)$/.test(s) || /[\d.]$/.test(s)) return s + c;
    if (/(^| )CROSS [A-Z]{2,5}$/.test(s)) return s + ' ' + c;
    return word ? s + ' ' + c : s + c;
  }
  if (/^[A-Z]$/.test(c)) { if (!s || s.endsWith(' ')) return s + c; return word || /^(FL)?[\d.]+$/.test(lw) || /^M\.\d*$/.test(lw) ? s + ' ' + c : s + c }
  if (c === '.' || c === '/') return s + c;
  return s;
}
function atcBack(s) { const m = /(^| )(OWN NAV|CLB|DES|HDG|DCT|LEFT|RIGHT|SPD|FREQ|QNH|SQ|HOLD|EXPECT|MAINT|CROSS|RATE|FL|M\.) ?$/.exec(s); return m ? s.slice(0, m.index) : s.slice(0, -1) }
// RATE: +/− right after the level of CLB / DES starts it (once per instruction)
const ATC_LVL = x => /^FL\d{2,3}$/.test(x || '') || /^\d{3,5}$/.test(x || '');
function pmRate(c) { const w = c.split(' '), last = w[w.length - 1], prev = w[w.length - 2]; return ATC_LVL(last) && (prev === 'CLB' || prev === 'DES') && !/(^| )RATE /.test(c) }
// what +/− does now, under the key
function pmCap(cur) { if (ACT && ACT.rs != null) return 'RATE + / − / –'; const c = String(cur || '').replace(/ $/, ''), w = c.split(' ');
  if (pmRate(c)) return 'RATE'; if (ATC_LVL(w[w.length - 1]) && w[w.length - 3] === 'CROSS') return 'or above / below'; return 'or greater / less' }
// the rate ends: RATE without digits goes away, otherwise the sign is written after the digits (RATE 2000+)
function rsEnd(p) { if (!p || p.rs == null) return; p.cur = / RATE $/.test(p.cur) ? p.cur.replace(/ RATE $/, '') : p.cur.replace(/ +$/, '') + p.rs; p.rs = null }
function atcCommit(p) {
  rsEnd(p);
  const t = atcOrder(String(p.cur || '').replace(/·/g, ' ').replace(/\s+/g, ' ').trim()).replace(/(^| )FREQ (\d{3})(?:\.(\d*))?(?= |$)/g, (x, a, m, dec) => a + 'FREQ ' + m + '.' + (dec || '').padEnd(2, '0')); if (!t) return false;
  const o = API.ofpOf(p.oid); if (!o || o.closed || o.void) return false;
  const parts = atcParts(API.ofpVal(o, p.key)); parts.push(utcHM() + ' ' + t);
  API.ofpSet(p.oid, p.key, parts.join(NOTE_SEP)); p.cur = ''; p.abc = !!p.note;
  if (API.atcDone) API.atcDone(p.oid, p.key, t);
  return true;
}
function atcRefresh(p) { const o = API.ofpOf(p.oid), el = document.getElementById(nbId(p.oid, p.key)); if (o && el && API.noteBtn) { document.querySelectorAll('.ofp-notebtn span.last').forEach(x => x.classList.remove('last')); el.outerHTML = API.noteBtn(o, p.key, p.wpt, false) } }
// note = a free note (side rail): the same list with the UTC time, the keypad starts on letters;
// keep = the page is not scrolled to the list (a note from the rail goes to the overview at the bottom of the page)
function openAtc(oid, key, label, pts, wpt, note, keep) {
  const o = API.ofpOf(oid); if (!o || o.closed || o.void) return;
  rtDrop(ACT); const p = ACT; ACT = { mode: 'atc', oid, key, label: label || wpt || '', wpt: wpt || label || '', pts: Array.isArray(pts) ? pts : [], cur: '', abc: !!note, note: !!note, keep: !!keep }; HINT = null;
  leave(p); renderDock();
}
function atcPress(code) {
  const o = API.ofpOf(ACT.oid); if (!o) { close(); return }
  if (code === 'done') { close(); return }
  // a rate being typed ends with any key but a digit, +/−, ⌫ or ABC
  if (ACT.rs != null && !(/^at:\d$/.test(code) || code === 'pm:' || code === 'bk' || code === 'abc:')) rsEnd(ACT);
  if (code === 'add') { if (!atcCommit(ACT)) HINT = 'Nejdřív instrukce, pak Přidat ›.' }
  else if (code === 'bk') { if (ACT.rs != null && / RATE $/.test(ACT.cur)) { ACT.cur = ACT.cur.replace(/ RATE $/, ''); ACT.rs = null } else ACT.cur = atcBack(ACT.cur) }
  // +/−: after the level of CLB / DES → RATE (sign at the end, the rate typed before it); then + → − → no sign.
  // After another number (CROSS LANUX FL280, MAINT FL150, a rate typed by hand): + (or above / greater) → − → nothing.
  else if (code === 'pm:') {
    if (ACT.rs != null) ACT.rs = ACT.rs === '+' ? '-' : ACT.rs === '-' ? '' : '+';
    else { const c = ACT.cur.replace(/ $/, ''), w = c.split(' '), last = w[w.length - 1], prev = w[w.length - 2];
      if (pmRate(c)) { ACT.cur = c + ' RATE '; ACT.rs = '+' }
      else if (/\d\+$/.test(c)) ACT.cur = c.slice(0, -1) + '-'; else if (/\d-$/.test(c)) ACT.cur = c.slice(0, -1); else if (/\d$/.test(c)) ACT.cur = c + '+';
      else HINT = '+/− se píše za hladinu nebo číslo: CLB FL240 RATE 2000+, CROSS LANUX FL280- (or below).' } }
  else if (code === 'abc:') ACT.abc = !ACT.abc;
  else if (code === 'ipad:') { const p = ACT; close(); if (API.noteSheet) API.noteSheet(p.oid, p.key, p.wpt); return }
  else if (code.startsWith('ad:')) { const parts = atcParts(API.ofpVal(o, ACT.key)); parts.splice(+code.slice(3), 1); API.ofpSet(ACT.oid, ACT.key, parts.join(NOTE_SEP)) }
  else if (code.startsWith('pt:')) { ACT.cur = ACT.cur.replace(/(^| )(DCT|CROSS|THEN)( [A-Z0-9]*)?$/, (x, a, w) => a + w + ' ' + code.slice(3) + (w === 'CROSS' ? ' ' : '')); ACT.abc = false }
  else if (code.startsWith('at:')) { const c = code.slice(3), was = ACT.cur; ACT.cur = atcType(ACT.cur, c); if (c === 'DCT' || c === 'CROSS' || c === 'THEN') ACT.abc = true; if (ACT.cur === was && /^\d$/.test(c)) HINT = DIG_HINT.freq }
  atcRefresh(ACT); renderDock();
}
// ---- guidance: after a word, the keys that usually follow it are lit and the rest dimmed (still usable) ----
// CLB / DES → FL or an altitude · HDG → LEFT / RIGHT and the heading · SPD → M. or knots · FREQ, QNH, SQ → digits ·
// HOLD → the point (ABC) · EXPECT, MAINT → what is expected / kept. A value with all its digits = instruction complete → Přidat ›.
const ATC_NEXT = { CROSS: { t: [], d: 0, abc: 1 }, THEN: { t: [], d: 0, abc: 1 }, CLB: { t: ['FL'], d: 1 }, DES: { t: ['FL'], d: 1 }, HDG: { t: ['LEFT', 'RIGHT'], d: 1 }, LEFT: { t: ['HDG'], d: 1 }, RIGHT: { t: ['HDG'], d: 1 },
  SPD: { t: ['M.'], d: 1 }, FREQ: { t: [], d: 1, dot: 1 }, QNH: { t: [], d: 1 }, SQ: { t: [], d: 1 }, HOLD: { t: [], d: 0, abc: 1 },
  EXPECT: { t: ['CLB', 'DES', 'FL', 'DCT', 'HDG', 'SPD'], d: 1, abc: 1 }, MAINT: { t: ['FL', 'SPD', 'M.', 'HDG'], d: 1 } };
// digits a value needs before the instruction is complete
const ATC_MIN = { FL: 3, HDG: 3, LEFT: 3, RIGHT: 3, SPD: 3, FREQ: 6, QNH: 3, SQ: 4, CLB: 3, DES: 3, MAINT: 3, EXPECT: 3 };
function atcGuide(s) {
  const t = String(s || '').trim(); if (!t) return null;
  if (/(^| )OWN NAV$/.test(t)) return { done: true };
  const w = t.split(' '), last = w[w.length - 1], prev = w[w.length - 2];
  const verb = VERB_FL.includes(prev);
  // FL first: CLB / DES are lit too (FL360 CLB is written CLB FL360)
  if (last === 'FL') return { t: verb ? [] : ['CLB', 'DES'], d: 1 };
  // CROSS LANUX → its level (FL or digits); CROSS LANUX FL280 → done, +/− for at or above / below
  if (w[w.length - 2] === 'CROSS' && !ATC_W.includes(last)) return { t: ['FL'], d: 1 };
  const cross = w[w.length - 3] === 'CROSS';
  if (cross && /^\d{3,5}$/.test(last)) return { done: true, pm: 1 };
  let m = /^FL(\d+)$/.exec(last); if (m) return m[1].length < 3 ? { t: verb || cross ? [] : ['CLB', 'DES'], d: 1 } : verb || cross ? { done: true, pm: 1 } : { done: true, t: ['CLB', 'DES'], pm: 1 };
  // HDG LEFT → the heading; HDG 180 → done, LEFT / RIGHT still lit (written HDG LEFT 180)
  if ((last === 'LEFT' || last === 'RIGHT') && prev === 'HDG') return { t: [], d: 1 };
  if (/^\d+$/.test(last) && prev === 'HDG' && last.length >= 3) return { done: true, t: ['LEFT', 'RIGHT'] };
  m = /^M\.(\d*)$/.exec(last); if (m) return m[1].length < 2 ? { t: [], d: 1 } : { done: true };
  if (ATC_NEXT[last]) return ATC_NEXT[last];
  if (/^[\d.]+$/.test(last) && prev && ATC_MIN[prev] && last.replace(/\D/g, '').length < ATC_MIN[prev]) return { t: [], d: 1, dot: prev === 'FREQ' };
  if (/^\d{3,5}$/.test(last) && ['CLB', 'DES', 'MAINT'].includes(prev)) return { done: true, pm: 1 };
  return { done: true };
}
function atcLight(d, cur) {
  const pm = d.querySelector('#ak-ctx [data-ak="pm:"]');
  // a rate is being typed: digits and +/− lit, Přidat › once there is a number
  if (ACT && ACT.rs != null) { d.querySelectorAll('#ak-ctx [data-ak], #ak-dig [data-ak]').forEach(b => { const c = b.dataset.ak; b.classList.add(/^at:\d$/.test(c) || c === 'pm:' ? 'go' : 'dim') }); if (/\d$/.test(cur)) { const a = d.querySelector('#ak-act [data-ak="add"]'); if (a) a.classList.add('go') } return }
  const g = atcGuide(cur); if (!g) return;
  if (g.done) { const a = d.querySelector('#ak-act [data-ak="add"]'); if (a) a.classList.add('go'); (g.t || []).forEach(c => { const b = d.querySelector(`#ak-ctx [data-ak="at:${c}"]`); if (b) b.classList.add('go') }); if (g.pm && pm) pm.classList.add('go'); return }
  d.querySelectorAll('#ak-ctx [data-ak]').forEach(b => { const c = b.dataset.ak; const on = c === 'abc:' ? !!g.abc : c.startsWith('at:') && g.t.includes(c.slice(3)); b.classList.add(on ? 'go' : 'dim') });
  d.querySelectorAll('#ak-dig [data-ak]').forEach(b => { const c = b.dataset.ak.slice(3); const on = /^\d$/.test(c) ? !!g.d : c === '.' && !!g.dot; b.classList.add(on ? 'go' : 'dim') });
}
function renderAtc() {
  const o = API.ofpOf(ACT.oid), id = nbId(ACT.oid, ACT.key), el = document.getElementById(id);
  const sheetOpen = !!document.querySelector('#sheet:not([hidden])');
  if (!o || o.closed || o.void || !el || sheetOpen) { if (!o || o.closed || o.void || !el) ACT = null; hideDock(); return }
  el.classList.add('editing');
  const d = dockEl(), cur = ACT.cur;
  d.querySelector('#ak-title').textContent = (ACT.note ? 'POZNÁMKA · ' : 'ATC · ') + ACT.label;
  const hint = d.querySelector('#ak-hint'); hint.classList.toggle('warn', !!HINT);
  hint.innerHTML = cur ? `<span class="ak-noteread">${esc(cur)}<span class="ak-caret"></span>${ACT.rs ? esc(ACT.rs) : ''}</span>` : esc(HINT || (ACT.note ? 'Volný text písmeny a číslicemi, delší přes Text z iPadu. Přidat › zapíše s časem UTC.' : 'Jak zazní: CLB / DES a výška (FL a číslo), HDG a kurz, DCT a bod, CROSS a bod a hladina… Přidat › zapíše s časem UTC, další instrukce hned za ní.'));
  const parts = atcParts(API.ofpVal(o, ACT.key));
  let ch = (API.noteSheet ? '<button type="button" class="ak-chip pre" data-ak="ipad:">Text z iPadu<small>volný text</small></button>' : '') + (parts.length ? '<span class="ak-cl">Zapsáno:</span>' : '') + parts.map((x, i) => `<span class="ak-ent">${esc(x)}<button type="button" data-ak="ad:${i}" aria-label="Smazat ${esc(x)}">×</button></span>`).join('');
  // after DCT and its point: THEN and the next point (DCT RAPET THEN ARPEG – the points between are skipped too)
  if (/(^| )(DCT|CROSS|THEN)( [A-Z0-9]*)?$/.test(cur) && ACT.pts.length) ch = (/(^| )(DCT|THEN) [A-Z0-9]{2,7}$/.test(cur) ? '<button type="button" class="ak-chip pre" data-ak="at:THEN">THEN ›<small>pak další bod</small></button>' : '') + '<span class="ak-cl">Body tratě:</span>' + ACT.pts.map(x => `<button type="button" class="ak-chip" data-ak="pt:${esc(x)}">${esc(x)}</button>`).join('');
  d.querySelector('#ak-chips').innerHTML = ch;
  const ctx = d.querySelector('#ak-ctx');
  if (ACT.abc) { ctx.className = 'ak-ctx abc'; ctx.innerHTML = letters('at:', null) + keyBtn('abc:', '‹ INSTR.', 't sm', 'tlačítka') + keyBtn('at: ', 'MEZERA', 't sm') }
  else { ctx.className = 'ak-ctx c5'; ctx.innerHTML = grid(ATC_TOK, null, 'at:') + keyBtn('at:CROSS', 'CROSS', 't sm', 'bod a hladina') + keyBtn('abc:', 'ABC', 't', 'písmena') + keyBtn('at: ', 'MEZERA', 't sm') + keyBtn('pm:', '+/−', 't', pmCap(cur)) + keyBtn('at:OWN NAV', 'OWN NAV', 't sm', 'resume own') }
  d.querySelector('#ak-dig').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(n => keyBtn('at:' + n, n)).join('') + keyBtn('at:.', '.') + keyBtn('at:0', '0') + keyBtn('at:/', '/');
  d.querySelector('#ak-act').innerHTML = keyBtn('bk', '⌫', 'bk', 'smazat') + keyBtn('add', 'Přidat ›', 't nx', 's časem UTC') + keyBtn('done', 'Hotovo', 't okk');
  paintGroups(d, null);
  if (!ACT.abc) atcLight(d, cur);
  const was = d.hidden; d.hidden = false;
  requestAnimationFrame(() => { document.body.style.paddingBottom = (d.offsetHeight + 16) + 'px'; if (was || VIS !== id) { VIS = id; if (!ACT || !ACT.keep) ensureVisible(id) } });
}

// ---------- numbers only: performance fields (TO / LD weight, V-speeds, distances, flaps) ----------
// The iPad has no keyboard with digits only; these fields (inputmode="none", class npad) get the eTechLog keypad instead.
// The value goes into the field itself (input event), so saving and the limit check stay as for typing.
// an OFP field is found by its OFP and data-of; a field of the crew form (security search time) by its data-k; any other (a form in a sheet) by its id
const numEl = p => { if (!p) return null; if (p.el && p.el.isConnected) return p.el;
  // after a re-render: the visible one of the fields with that key (landing time is both in "Let" and in the summary)
  if (p.of) { const c = document.querySelector(`[data-ofp="${CSS.escape(p.ofp)}"]`); if (!c) return null; const a = [...c.querySelectorAll(`input.npad[data-of="${CSS.escape(p.of)}"]`)]; return a.find(e => e.offsetParent) || a[0] || null }
  if (p.k) return document.querySelector(`input.npad[data-k="${CSS.escape(p.k)}"]`); const e = p.id ? document.getElementById(p.id) : null; return e && e.matches('input.npad') ? e : null };
// leaving a number field: the app finishes the value (a time typed as minutes only gets its hour)
function numLeave(p) { numMark(p, false); const el = numEl(p); if (el && API && API.commit) API.commit(el) }
function numMark(p, on) { const el = numEl(p), f = el && el.closest('.fld'); if (f) f.classList.toggle('npad-on', on) }
function openNum(el) {
  if (el.readOnly || el.disabled) return; const c = el.closest('[data-ofp]'), of = el.dataset.of || null, k = of ? null : (el.dataset.k || null), id = of || k ? null : (el.id || null);
  if (of ? !c : !(k || id)) return;
  const p = ACT; if (p && p.mode === 'num' && (of ? p.of === of && p.ofp === c.dataset.ofp && numEl(p) === el : k ? p.k === k : p.id === id)) return;
  rtDrop(ACT);
  ACT = { mode: 'num', ofp: of ? c.dataset.ofp : null, of, k, id, el, fresh: !!el.value }; HINT = null; leave(p); numMark(ACT, true); renderDock();
}
function numSet(el, v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })) }
function numPress(code) {
  const el = numEl(ACT); if (!el) { close(); return }
  if (code === 'done') { close(); try { el.blur() } catch (e) { } return }
  if (code === 'next') {
    // next field in page order, whichever keyboard it uses (Power, MA grad: iPad keyboard); a prefilled flaps field is jumped over
    const nx = API && API.nextField ? API.nextField(el) : null;
    if (nx) { const p = ACT; ACT = null; numLeave(p); nx.focus(); if (nx.matches('input.npad')) openNum(nx); else hideDock() } else { close(); try { el.blur() } catch (e) { } } return;
  }
  if (code === 'bk') { const a = ACT, fr = a.fresh; a.fresh = false; numSet(el, fr ? '' : el.value.slice(0, -1)) }
  else if (code === 'n:now') {
    // NOW = the current time in UTC; the event (off-block, take-off…) happens now, nothing else to type: the keypad closes
    numSet(el, utcNow()); ACT.fresh = false;
    // an ATO (the field has an ETO) goes on to the fuel of that point, like ON TIME
    if ('eto' in el.dataset) { const nx = API && API.nextField ? API.nextField(el) : null; if (nx) { const p = ACT; ACT = null; numLeave(p); nx.focus(); if (nx.matches('input.npad')) openNum(nx); else hideDock(); return } }
    close(); try { el.blur() } catch (e) { } return }
  else if (code === 'n:ontime' || code === 'n:ok') {
    // ON TIME = the point's ETO as its ATO; OK = RVSM check in order – both move on like Další ›
    const v = code === 'n:ok' ? 'OK' : el.dataset.eto; if (!v) return; numSet(el, v); ACT.fresh = false;
    const nx = API && API.nextField ? API.nextField(el) : null; if (nx) { const p = ACT; ACT = null; numLeave(p); nx.focus(); if (nx.matches('input.npad')) openNum(nx); else hideDock() } else { close(); try { el.blur() } catch (e) { } } return }
  else if (code.startsWith('n:')) { const d = code.slice(2), cur = ACT.fresh ? '' : el.value; if (d === '.' && (!el.dataset.dec || cur.includes('.'))) return;
    // + / − set the sign of the value (pressed before or after the digits)
    if (d === '+' || d === '-') { if (!el.dataset.sign) return; numSet(el, d + cur.replace(/^[+-]/, '')); ACT.fresh = false; renderNum(); return }
    if (el.classList.contains('t4') && cur.replace(/\D/g, '').length >= 4) return;   // a time has four digits at most
    const a = ACT; a.fresh = false; numSet(el, cur === '' && d === '.' ? '0.' : cur + d) }
  renderNum();
}
const utcNow = () => { const d = new Date(); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') };
// the time shown under NOW follows the clock while the keypad is open
let NOW_T = null;
function nowTick() { if (NOW_T) return; NOW_T = setInterval(() => { const k = document.querySelector('#akdock:not([hidden]) .now-key small'); if (k) { const t = utcNow() + ' UTC'; if (k.textContent !== t) k.textContent = t } }, 5000) }
function renderNum() {
  // a field in a form sheet gets the keypad over the sheet; a page field under an open sheet does not
  const el = numEl(ACT); const inSheet = !!(el && el.closest('#sheet')); const sheetOpen = !inSheet && !!document.querySelector('#sheet:not([hidden])');
  if (!el || el.readOnly || el.disabled || sheetOpen) { if (!el || el.readOnly || el.disabled) { const p = ACT; ACT = null; leave(p) } hideDock(); return }
  numMark(ACT, true);
  const d = dockEl(), f = el.closest('.fld'), lab = f ? (f.querySelector('span') || f).childNodes[0].textContent.trim() : (el.getAttribute('aria-label') || ACT.of || ACT.k || ACT.id);
  d.querySelector('#ak-title').textContent = lab;
  const mx = el.dataset.max ? +el.dataset.max : null, over = mx != null && el.value !== '' && +el.value > mx;
  const hint = d.querySelector('#ak-hint'); hint.classList.toggle('warn', over);
  hint.textContent = over ? `Víc než maximum ${mx}.` : (ACT.fresh && el.value ? 'První číslice nahradí hodnotu. ' : '') + 'Další › = další pole, Hotovo zavře.' + (mx != null ? ` Max ${mx}.` : '');
  d.querySelector('#ak-chips').innerHTML = '';
  const ctx = d.querySelector('#ak-ctx'); ctx.className = 'ak-ctx read';
  // ON TIME (ATO = ETO) and OK (RVSM check) – one big key next to the value, easy to hit
  const nowK = el.dataset.now ? keyBtn('n:now', 'NOW', 't wide-act now-key', utcNow() + ' UTC') : '';
  const big = el.dataset.eto && nowK ? `<div class="ak-two">${keyBtn('n:ontime', 'ON TIME', 't wide-act', 'ATO = ETO ' + el.dataset.eto)}${nowK}</div>`
    : el.dataset.eto ? keyBtn('n:ontime', 'ON TIME', 't wide-act', 'ATO = ETO ' + el.dataset.eto) : el.dataset.ok ? keyBtn('n:ok', 'OK', 't wide-act', 'kontrola v pořádku') : nowK;
  if (el.dataset.now) nowTick();
  ctx.innerHTML = `<div class="ak-readout"><span class="sl">${esc(lab)}</span><span class="rv">${esc(el.value || '–')}</span></div>${big}`;
  d.querySelector('#ak-dig').innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(n => keyBtn('n:' + n, n)).join('') + (el.dataset.dec ? keyBtn('n:.', '.', '', 'tečka', /\./.test(ACT.fresh ? '' : el.value)) : el.dataset.sign ? keyBtn('n:+', '+', '', 'plus') : '<span></span>') + keyBtn('n:0', '0') + (el.dataset.sign ? keyBtn('n:-', '−', '', 'minus') : '<span></span>');
  d.querySelector('#ak-act').innerHTML = keyBtn('bk', '⌫', 'bk', 'smazat') + keyBtn('next', 'Další ›', 't nx') + keyBtn('done', 'Hotovo', 't okk');
  paintGroups(d, null);
  const was = d.hidden; d.hidden = false; d.classList.toggle('over-sheet', inSheet); const key = 'num' + (ACT.of || ACT.k || ACT.id);
  requestAnimationFrame(() => {
    if (inSheet) {
      // the sheet scrolls by itself: room under its fields for the keypad, the field moved above it
      const sb = el.closest('.sheet-body'); if (sb) sb.style.paddingBottom = (d.offsetHeight + 16) + 'px';
      if ((was || VIS !== key) && sb) { VIS = key; const r = el.getBoundingClientRect(), lim = innerHeight - d.offsetHeight - 12, top = sb.getBoundingClientRect().top + 8; if (r.bottom > lim || r.top < top) sb.scrollBy({ top: r.bottom > lim ? r.bottom - lim : r.top - top, behavior: 'smooth' }) }
      return }
    document.body.style.paddingBottom = (d.offsetHeight + 16) + 'px'; if (was || VIS !== key) { VIS = key; const r = el.getBoundingClientRect(), lim = innerHeight - d.offsetHeight - 12; if (r.bottom > lim || r.top < 130) window.scrollBy({ top: r.bottom > lim ? r.bottom - lim : r.top - 130, behavior: 'smooth' }) } });
}

// ---------- per-pilot settings (Můj účet) ----------
let DRAFT = null;
function cfgInner() {
  const c = DRAFT;
  return `<div class="ak-presets"><button type="button" class="linkbtn" data-ak-preset="icao">Obnovit výchozí pořadí</button></div>
    <div class="ak-cfg">${Object.keys(DEF).map(t => `<div><p class="label">${TYPE_NAME[t]}</p><ol>${c[t].map((x, i) => {
      const d = DEF[t][x.k];
      return `<li class="ak-crow${x.on ? '' : ' off'}"><label><input type="checkbox" data-ak-cfg="${t}|${x.k}"${x.on ? ' checked' : ''}>${esc(d.l)}</label><span class="muted">${d.d ? esc(d.d) : d.skip ? 'přes tlačítko' : ''}</span><span class="sp"></span><button type="button" class="ak-mv" data-ak-mv="${t}|${x.k}|-1" aria-label="${esc(d.l)} výš"${i === 0 ? ' disabled' : ''}>↑</button><button type="button" class="ak-mv" data-ak-mv="${t}|${x.k}|1" aria-label="${esc(d.l)} níž"${i === c[t].length - 1 ? ' disabled' : ''}>↓</button></li>`;
    }).join('')}</ol></div>`).join('')}</div>
    <label class="fld"><span>Rychlé poznámky k ATIS (oddělte čárkou; _ = doplníte na klávesnici, např. TWY _ CLSD)</span><input type="text" id="ak-rem" value="${esc(c.rem.join(', '))}" autocomplete="off" spellcheck="false" autocapitalize="characters"></label>`;
}
function cfgEditor() { DRAFT = userCfg(); return `<div id="ak-cfgbox">${cfgInner()}</div>` }
function cfgRedraw(focusSel) { const b = document.getElementById('ak-cfgbox'); if (!b) return; const rem = document.getElementById('ak-rem'); if (rem) DRAFT.rem = remList(rem.value); b.innerHTML = cfgInner(); if (focusSel) { const x = b.querySelector(focusSel); if (x && !x.disabled) x.focus() } }
const remList = s => String(s || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean).slice(0, 12);
function cfgResult() { const rem = document.getElementById('ak-rem'); if (rem) DRAFT.rem = remList(rem.value); return sanitize(DRAFT) }

// ---------- events ----------
let KDOWN = null, KSKIP = 0, KPOS = null;
function bind(api) {
  API = api;
  document.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') return; const k = e.target.closest && e.target.closest('#akdock [data-ak]');
    if (KDOWN) KDOWN.k.classList.remove('down'); KDOWN = null; if (!k || k.disabled) return; KDOWN = { k, x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId }; k.classList.add('down') }, true);
  document.addEventListener('pointerup', e => { const d = KDOWN; KDOWN = null; if (!d || e.pointerId !== d.id) return; d.k.classList.remove('down');
    const over = document.elementFromPoint(e.clientX, e.clientY), same = over && over.closest('[data-ak]') === d.k;
    if (!same || !d.k.isConnected || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 18 || Date.now() - d.t > 1500) return;
    KSKIP = Date.now(); KPOS = { x: e.clientX, y: e.clientY, t: KSKIP }; press(d.k.dataset.ak) }, true);
  // and where the browser still sends that tap: off the keypad, at the same spot, right after the press – ignored
  window.addEventListener('click', e => { const k = KPOS; if (!k || Date.now() - k.t > 700) return;
    if (e.target.closest && e.target.closest('#akdock')) return;
    if (Math.hypot(e.clientX - k.x, e.clientY - k.y) > 30) return;
    KPOS = null; e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation() }, true);
  document.addEventListener('pointercancel', () => { if (KDOWN) KDOWN.k.classList.remove('down'); KDOWN = null }, true);
  // long press on an ATIS box: a thin bar fills along its bottom edge, at the end the box is marked; the tap that follows is ignored
  let LP = null, LPDONE = false, LPSKIP = 0;
  const lpEnd = () => { if (!LP) return; clearTimeout(LP.t); clearTimeout(LP.t0); LP.el.classList.remove('lp'); LP = null };
  document.addEventListener('pointerdown', e => {
    lpEnd(); LPDONE = false; if (e.button) return;
    const sl = e.target.closest && e.target.closest('.ak-slot[data-ak-slot]:not(.hdr)'); if (!sl) return;
    const f = ctxOf(sl.dataset.akO, sl.dataset.akF); if (!f || f.type !== 'atis') return; const s = f.L[+sl.dataset.akSlot]; if (!s) return;
    const d = LP = { el: sl, x: e.clientX, y: e.clientY, id: e.pointerId };
    d.t0 = setTimeout(() => { if (LP === d) sl.classList.add('lp') }, 300);
    d.t = setTimeout(() => { if (LP !== d) return; lpEnd(); LPDONE = true; hiToggle(f.o.ofpId, f.key, s.k) }, HOLD_MS) }, true);
  document.addEventListener('pointermove', e => { if (LP && e.pointerId === LP.id && Math.hypot(e.clientX - LP.x, e.clientY - LP.y) > 12) lpEnd() }, true);
  document.addEventListener('pointerup', () => { lpEnd(); if (LPDONE) { LPSKIP = Date.now(); LPDONE = false } }, true);
  document.addEventListener('pointercancel', () => { lpEnd(); LPDONE = false }, true);
  document.addEventListener('contextmenu', e => { if (e.target.closest && e.target.closest('.atf .ak-slot')) e.preventDefault() }, true);
  document.addEventListener('click', e => {
    if (Date.now() - LPSKIP < 800 && e.target.closest && e.target.closest('[data-ak-slot]')) { LPSKIP = 0; return }
    // tapping a named route in the field opens it for a change of the name
    const rt = e.target.closest('[data-ak-rt]'), sl = rt && rt.closest('[data-ak-slot]');
    if (sl) {
      let i = +rt.dataset.akRt;
      if (ACT && ACT.nm && ACT.oid === sl.dataset.akO && ACT.key === sl.dataset.akF && ACT.nm.i < i) { const f0 = ctxOf(ACT.oid, ACT.key); if (f0 && !rtParse(f0.v.via[ACT.nm.i]).n) i-- }
      open(sl.dataset.akO, sl.dataset.akF, +sl.dataset.akSlot);
      const f = ACT && ctxOf(ACT.oid, ACT.key);
      if (f && isTaxi(f) && isNamed(f.v.via[i])) { ACT.nm = { i }; ACT.fresh = false; refreshField(ACT.oid, ACT.key); renderDock() }
      return;
    }
    const ra = e.target.closest('[data-ak-rts],[data-ak-rtno]');
    if (ra) {
      if (ra.dataset.akRts) { if (!rtSaveKey(ra.dataset.akRts)) return } else rtNoAdd(ra.dataset.akRtno.split('|').slice(0, 2).join('|'));
      refreshField(ra.dataset.akO, ra.dataset.akF); if (ACT && !ACT.mode) renderDock(); return;
    }
    const b = e.target.closest('[data-ak],[data-ak-slot],[data-ak-rem],[data-ak-new],[data-ak-mv],[data-ak-preset]'); if (!b || b.disabled) return;
    if (b.dataset.ak != null) { if (Date.now() - KSKIP < 800 && b.closest('#akdock')) return; press(b.dataset.ak); return }
    if (b.dataset.akSlot != null) { open(b.dataset.akO, b.dataset.akF, +b.dataset.akSlot); return }
    if (b.dataset.akRem != null) {
      // a quick note ending in FREQ (or with _) opens the keypad at the place for the value: FREQ → the frequency digits
      const rm = b.dataset.akRem; if (rm.includes('_') || /(^| )FREQ$/.test(rm.trim())) { openNote(b.dataset.akO, b.dataset.akF, rm.includes('_') ? rm : rm.trim() + ' _'); return }
      const f = ctxOf(b.dataset.akO, b.dataset.akF); if (!f) return;
      const note = (f.st.note.trim() ? f.st.note.trim() + ', ' : '') + b.dataset.akRem; save(f.o, f.key, { v: f.v, note, prev: f.prev });
      refreshField(f.o.ofpId, f.key); return;
    }
    if (b.dataset.akNew != null) {
      const f = ctxOf(b.dataset.akO, b.dataset.akNew); if (!f) return; const i = idxOf(f, 'info'); if (i < 0) return;
      open(b.dataset.akO, b.dataset.akNew, i); if (ACT) ACT.wantNew = true; HINT = f.v.info ? `Písmeno nového ATIS. Hodnoty z ${f.v.info} zůstanou – přepíšete jen to, co se změnilo.` : null; renderDock(); return;
    }
    if (b.dataset.akPreset) { const rem = DRAFT.rem; DRAFT = presetCfg(b.dataset.akPreset); DRAFT.rem = rem; cfgRedraw(); return }
    if (b.dataset.akMv) { const [t, k, dd] = b.dataset.akMv.split('|'), L = DRAFT[t], i = L.findIndex(c => c.k === k), j = i + (+dd); if (j < 0 || j >= L.length) return; [L[i], L[j]] = [L[j], L[i]]; cfgRedraw(`[data-ak-mv="${t}|${k}|${dd}"]`) }
  });
  document.addEventListener('change', e => { const c = e.target.closest && e.target.closest('[data-ak-cfg]'); if (!c || !DRAFT) return; const [t, k] = c.dataset.akCfg.split('|'); const it = DRAFT[t].find(x => x.k === k); if (it) { it.on = c.checked; cfgRedraw() } });
  document.addEventListener('input', e => {
    const n = e.target.closest && e.target.closest('[data-ak-note]'); if (!n) return;
    const f = ctxOf(n.dataset.akO, n.dataset.akNote); if (!f) return; save(f.o, f.key, { v: f.v, note: n.value, prev: f.prev });
    const out = document.getElementById(domId(f.o, f.key) + '-out'); if (out) out.innerHTML = outHTML(ctxOf(f.o.ofpId, f.key));
  });
  // typing anywhere else (the note, another OFP field) puts the keypad away
  document.addEventListener('focusin', e => { const t = e.target; if (t && t.matches && t.matches('input.npad')) { openNum(t); return } if (ACT && t.matches && t.matches('input,textarea,select') && !t.closest('#akdock')) close() });
  document.addEventListener('keydown', e => {
    if (!ACT || e.metaKey || e.ctrlKey || e.altKey) return; if (e.target.closest && e.target.closest('input,textarea,select')) return;
    const d = document.getElementById('akdock'); if (!d || d.hidden) return;
    const key = e.key;
    if (ACT.mode === 'num') { if (/^[0-9.+-]$/.test(key)) press('n:' + key); else if (key === 'Backspace') press('bk'); else if (key === 'Enter' || key === 'Tab') press('next'); else if (key === 'Escape') press('done'); else return; e.preventDefault(); return }
    if (ACT.mode === 'atc') { if (/^[a-zA-Z0-9]$/.test(key)) press('at:' + key.toUpperCase()); else if (key === ' ' || key === '.' || key === '/') press('at:' + key); else if (key === 'Backspace') press('bk'); else if (key === 'Enter') press('add'); else if (key === 'Escape') press('done'); else return; e.preventDefault(); return }
    const f = ctxOf(ACT.oid, ACT.key); if (!f) return;
    if (ACT.mode === 'note') { if (key.length === 1 && /[A-Za-z0-9 \/,.\-]/.test(key)) press('nt:' + key.toUpperCase()); else if (key === 'Backspace') press('bk'); else if (key === 'Enter' || key === 'Escape') press('done'); else return; e.preventDefault(); return }
    const k = f.L[ACT.s].k;
    if (/^[0-9]$/.test(key)) press('d:' + key); else if (key === 'Backspace') press('bk'); else if (key === 'Enter' || key === 'Tab') press('next'); else if (key === 'Escape') press('done');
    else if (key === '/' || key === '-') press('d:' + key); else if (/^[a-zA-Z]$/.test(key) && (['info', 'route'].includes(k) || isTaxi(f))) press('let:' + key.toUpperCase()); else return;
    e.preventDefault();
  });
  const sh = document.getElementById('sheet'); if (sh && typeof MutationObserver !== 'undefined') new MutationObserver(() => renderDock()).observe(sh, { attributes: true, attributeFilter: ['hidden'] });
}
// after every app render: keep the keypad on its field, or put it away when the field is gone
function after() { if (ACT) renderDock(); else hideDock() }

return {
  bind, field, after, cfgEditor, cfgResult, lineOf, plan, FIELDS, openAtc, nbId, openNum, domId, openField: (oid, key) => open(oid, key), rtUsedAll, rtMark,
  // the sheet closes: a keypad for one of its fields goes too
  closeNum: () => { if (ACT && ACT.mode === 'num' && !numEl(ACT)) close() },
  // for tests
  _: { DEF, PRESETS, presetCfg, sanitize, empty, slotsOf, fmtSlot, outSlot, atomsStr, apply, setSlot, firstEmpty, nextIdx, fmtRoute, okDigit, fmtTrend, fmtVia, isNamed, rtParse, rtKnown, rtQuick, rtAsk, rtChips, rtUsed, atcType, atcBack, atcCommit, atcGuide, atcOrder, noteFreq, fmtFreq, get ACT() { return ACT }, set ACT(x) { ACT = x }, get API() { return API }, get HINT() { return HINT } }
};
})();
