'use strict';
/* =====================================================================
   Elan organ view — deterministic: every pixel = render(t), t = virtual ms.
   Captain in the centre · one Elan per department around it.
   Sources: ?log=<url> (recorded log, default events-sample.json)
            ?live=<url> (poll endpoint — see plan.html «live contract»)
   Flags:   ?clean=1 hide controls · ?autoplay=1 · ?theme=dark · ?t=<ms> · ?promo=<mp4> (showcase video when the log has no url)
   Hook:    window.ORGAN = { load(json), seek(ms), duration(), play(), pause(), chapters(), events() }
            window.ORGAN_INLINE (object) — a log embedded by the page (HyperFrames render: no fetch)
   ===================================================================== */
const Q = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const S = (tag, attrs = {}, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = x => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeBack = x => { x = clamp(x, 0, 1); const c = 1.5; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const lerp = (a, b, k) => a + (b - a) * k;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
if (Q.get('clean')) document.body.classList.add('clean');
if (Q.get('theme')) document.documentElement.dataset.theme = Q.get('theme');
const SHOW_MS = 7000; const showMs = ev => ev?.artifact?.showMs || SHOW_MS;

/* ---------- fit 1920×1080 to the window (skipped inside a HyperFrames render) ---------- */
function fit() { if (window.ORGAN_NOFIT) return; const k = Math.min(innerWidth / 1920, innerHeight / 1080); $('stage').style.transform = `scale(${k})`; }
addEventListener('resize', fit); fit();

/* ---------- timeline ---------- */
let EV = [], DUR = 0, live = false, liveSeq = 0;
const IDLE_SAY = '엘란들이 쉬고 있습니다. 일이 들어오면 깨어납니다.';
const showUrl = ev => ev?.artifact?.url && /\.(mp4|webm)$/i.test(ev.artifact.url) ? ev.artifact.url : (ev?.artifact?.kind === 'video' && Q.get('promo')) || null;
function dwell(ev) {
  let d = { 'member.joined': 420, 'signal.sent': 900, 'handoff': 1000, 'assign': 380, 'node.progress': 750, 'node.started': 1100, 'node.done': 650, 'artifact.produced': 2300, 'verify': 2600, 'human.needed': 2400, 'human.replied': 2400, 'organ.formed': 1600, 'captain.elected': 2200, 'aggregate': 3600, 'consistency-check': 3400, 'conflict-resolved': 2200, 'shared': 2400, 'organ.dissolved': 2600, 'memory.saved': 6000 }[ev.type] ?? 900;
  if (ev.hold) d = Math.max(d, ev.hold); else if (ev.say) d = Math.max(d, clamp(ev.say.length * 92, 2400, 5800));
  if (ev.type === 'artifact.produced' && ev.showcase && showUrl(ev)) d += showMs(ev) + 600;
  return d;
}
function schedule(list) {
  let pa = window.ORGAN_INTRO_MS ?? 2600; // dormant intro
  list.forEach((ev, i) => {
    const prev = list[i - 1];
    if (prev) {
      const same = Date.parse(ev.at) - Date.parse(prev.at) < 1000 && !prev.say && !ev.say && !(prev.type === 'assign' && ev.type !== 'assign');
      pa += same ? (prev.type === 'assign' ? 380 : 260) : dwell(prev);
      if (ev.chapter) pa += 500;
    }
    ev.pa = pa;
  });
  DUR = list.length ? list[list.length - 1].pa + dwell(list[list.length - 1]) + 4000 : 0;
}

/* ---------- layout ---------- */
let LAY = null;
const AMB = Array.from({ length: 16 }, (_, i) => { const r = n => { const x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return x - Math.floor(x); }; return { x: 90 + r(1) * 1240, y: 140 + r(2) * 560, ph: r(3) * 6.28, sp: 0.4 + r(4) * 0.6, r: 8 + r(5) * 7, c: ['#4f46c8', '#a63d8c', '#b5740d', '#0f8b8d'][i % 4] }; });
const ambPos = (a, t) => ({ x: a.x + Math.sin(t / 1900 * a.sp + a.ph) * 26, y: a.y + Math.cos(t / 2300 * a.sp + a.ph * 1.3) * 18 });
const SPOTS = [{ x: 400, y: 262, side: -1 }, { x: 1030, y: 262, side: 1 }, { x: 400, y: 604, side: -1 }, { x: 1030, y: 604, side: 1 }, { x: 715, y: 650, side: 1 }, { x: 715, y: 214, side: 1 }];
function buildLayout(formed) {
  const depts = formed.depts || {}; const nodes = {}; (formed.nodes || []).forEach(n => nodes[n.id] = { ...n, deps: n.deps || [] });
  const capDept = Object.keys(depts).find(d => d === 'captain' || depts[d].captain) || null; const dk = Object.keys(depts).filter(d => d !== capDept); const spot = {}; dk.forEach((d, i) => spot[d] = SPOTS[i % SPOTS.length]);
  LAY = { capDept, dk, depts, nodes, order: (formed.nodes || []).map(n => n.id), spot, cap: { x: 715, y: 432 }, cx: 715, cy: 432, rx: 615, ry: 300, human: { x: 1335, y: 150 } };
  drawStatic();
}
const deptColor = d => LAY?.depts?.[d]?.color || '#3f4a6b';
const deptLabel = d => LAY?.depts?.[d]?.label || d;
const tasksOf = d => LAY.order.filter(id => LAY.nodes[id].dept === d);

/* ---------- static DOM ---------- */
const CELL = {}; let CAPG = null; const SLOTS = [];
function drawStatic() {
  const gE = $('gEdges'), gC = $('gCells'); gE.innerHTML = ''; gC.innerHTML = '';
  for (const d of LAY.dk) {
    const p = LAY.spot[d], c = deptColor(d);
    S('line', { x1: LAY.cap.x, y1: LAY.cap.y, x2: p.x, y2: p.y, stroke: 'var(--edge)', 'stroke-width': 3, 'stroke-dasharray': '6 8', id: 'sp-' + d }, gE);
    const g = S('g', { opacity: 0 }, gC);
    const halo = S('circle', { r: 74, fill: c, opacity: 0, filter: 'url(#glow)' }, g);
    const body = S('circle', { r: 56, fill: 'var(--card)', stroke: c, 'stroke-width': 4 }, g);
    const ring = S('circle', { r: 66, fill: 'none', stroke: c, 'stroke-width': 7, 'stroke-linecap': 'round', pathLength: 100, 'stroke-dasharray': '0 100', transform: 'rotate(-90)' }, g);
    const nuc = S('circle', { r: 16, fill: c }, g);
    const chk = S('path', { d: 'M-15 1 L-5 11 L16 -11', fill: 'none', stroke: '#fff', 'stroke-width': 6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: 0 }, g);
    const dot = S('circle', { cx: 42, cy: -42, r: 11, fill: 'var(--idle)', stroke: 'var(--card)', 'stroke-width': 3 }, g);
    const lbl = S('text', { y: 96, 'text-anchor': 'middle', class: 'lbl' }, g); lbl.textContent = (LAY.depts[d].elan || deptLabel(d).replace(/사업본부$/, '') + ' 엘란');
    const tag = S('text', { y: 119, 'text-anchor': 'middle', class: 'tag' }, g); tag.textContent = deptLabel(d);
    // task list on the outer side
    const list = S('g', {}, g); const rows = {};
    tasksOf(d).forEach((id, i) => { const y = (i - (tasksOf(d).length - 1) / 2) * 54 - 4; const x = p.side < 0 ? -86 : 86; const anchor = p.side < 0 ? 'end' : 'start';
      const dt = S('circle', { cx: x + (p.side < 0 ? 6 : -6) * 0 , cy: y - 6, r: 7, fill: 'var(--idle)' }, list);
      const tx = S('text', { x: x + (p.side < 0 ? -16 : 16), y, 'text-anchor': anchor, style: 'font-size:19px;font-weight:600;fill:var(--fg)' }, list); tx.textContent = LAY.nodes[id].label;
      const nt = S('text', { x: x + (p.side < 0 ? -16 : 16), y: y + 21, 'text-anchor': anchor, class: 'note' }, list);
      const nk = S('tspan', { style: 'font-weight:800' }, nt); const nn = S('tspan', {}, nt);
      rows[id] = { dt, tx, nt, nk, nn }; });
    CELL[d] = { g, halo, body, ring, nuc, chk, dot, rows, c, p };
  }
  CAPG = (() => {
    const g = S('g', { opacity: 0 }, gC);
    const halo = S('circle', { r: 84, fill: 'none', stroke: 'var(--cap)', 'stroke-width': 3, opacity: 0 }, g);
    S('circle', { r: 64, fill: 'var(--cap)' }, g);
    S('circle', { r: 18, fill: 'var(--bg)' }, g);
    const pill = S('g', { opacity: 0 }, g);
    S('rect', { x: -48, y: -112, width: 96, height: 32, rx: 16, fill: 'var(--cap)' }, pill);
    const pt = S('text', { y: -89, 'text-anchor': 'middle', style: 'font-size:18px;font-weight:700;fill:var(--bg)' }, pill); pt.textContent = '캡틴';
    const lbl = S('text', { y: 100, 'text-anchor': 'middle', class: 'lbl' }, g); lbl.textContent = '총괄 엘란';
    const tag = S('text', { y: 123, 'text-anchor': 'middle', class: 'tag' }, g); tag.textContent = '배정 · 취합 · 교차 확인';
    return { g, halo, pill };
  })();
  const gH = $('gHuman'); gH.innerHTML = '';
  S('circle', { cx: 0, cy: -26, r: 17, fill: 'var(--fg)' }, gH);
  S('path', { d: 'M-30 26 Q-30 -6 0 -6 Q30 -6 30 26 Z', fill: 'var(--fg)' }, gH);
  const ht = S('text', { y: 52, 'text-anchor': 'middle', class: 'tag' }, gH); ht.textContent = '사람';
  gH.setAttribute('transform', `translate(${LAY.human.x},${LAY.human.y})`);
  // ribbon: one row per department + captain row
  const rb = $('ribbon'); rb.innerHTML = '';
  for (const d of LAY.dk) { const ids = tasksOf(d); if (!ids.length) continue; const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = `<div class="dn"><i style="background:${deptColor(d)}"></i>${esc(deptLabel(d))}</div><div class="chips">${ids.map(id => `<span class="chip" id="chip-${id}" style="border-color:${deptColor(d)}"><i></i>${esc(LAY.nodes[id].label)}</span>`).join('')}</div><div class="track"><b id="trk-${d}" style="background:${deptColor(d)};width:0"></b></div><div class="cnt" id="cnt-${d}">0 / ${ids.length}</div>`; rb.appendChild(row); }
  const row = document.createElement('div'); row.className = 'row';
  if (LAY.capDept) { const ids = tasksOf(LAY.capDept); row.innerHTML = `<div class="dn"><i style="background:var(--cap)"></i>총괄(캡틴)</div><div class="chips">${ids.map(id => `<span class="chip" id="chip-${id}" style="border-color:var(--cap)"><i></i>${esc(LAY.nodes[id].label)}</span>`).join('')}</div><div class="track"><b id="trk-cap" style="background:var(--cap);width:0"></b></div><div class="cnt" id="cnt-cap">0 / ${ids.length}</div>`; }
  else row.innerHTML = `<div class="dn"><i style="background:var(--cap)"></i>총괄(캡틴)</div><div class="chips">${[['agg', '하나로 묶기'], ['cc', '교차 확인'], ['share', '사내 공유']].map(([k, l]) => `<span class="chip" id="chip-cap-${k}" style="border-color:var(--cap)"><i></i>${l}</span>`).join('')}</div><div class="track"><b id="trk-cap" style="background:var(--cap);width:0"></b></div><div class="cnt" id="cnt-cap">0 / 3</div>`; rb.appendChild(row);
  const sl = $('slots'); sl.innerHTML = ''; SLOTS.length = 0;
  for (let i = 0; i < 8; i++) { const x = (i % 2) * 223, y = 46 + Math.floor(i / 2) * 170; SLOTS.push({ x: 1418 + 16 + x, y: 104 + 16 + y }); const e = document.createElement('div'); e.className = 'slot empty'; e.style.left = 16 + x + 'px'; e.style.top = 16 + y + 'px'; sl.appendChild(e); }
}
function anyCurve(a, b) { const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - Math.abs(a.x - b.x) * 0.1; return `M${a.x} ${a.y} Q${mx} ${my} ${b.x} ${b.y}`; }

/* ---------- thumbnails (placeholder art per kind; artifact.thumb overrides) ---------- */
function thumb(a, color) {
  if (a.thumb) return /\.(mp4|webm)$/i.test(a.thumb) ? `<video src="${esc(a.thumb)}" muted loop playsinline></video>` : `<img src="${esc(a.thumb)}" alt="">`;
  const c = color, v2 = (a.version || 1) > 1;
  const box = s => `<svg viewBox="0 0 207 104" preserveAspectRatio="xMidYMid slice" xmlns="${NS}"><rect width="207" height="104" fill="var(--muted)"/>${s}</svg>`;
  switch (a.kind) {
    case 'table': return box(`<rect x="22" y="14" width="163" height="78" rx="4" fill="var(--card)" stroke="var(--border)"/><rect x="22" y="14" width="163" height="16" rx="4" fill="${c}"/>${[0,1,2,3].map(r => `<line x1="22" x2="185" y1="${46 + r * 14}" y2="${46 + r * 14}" stroke="var(--border)"/>`).join('')}<line x1="70" x2="70" y1="30" y2="92" stroke="var(--border)"/>${[0,1,2,3].map(r => `<rect x="30" y="${35 + r * 14}" width="${26 + (r * 7) % 13}" height="5" rx="2" fill="var(--idle)"/><rect x="78" y="${35 + r * 14}" width="${60 + (r * 19) % 40}" height="5" rx="2" fill="var(--idle)" opacity=".6"/>`).join('')}`);
    case 'doc': return box(`<rect x="66" y="8" width="76" height="92" rx="4" fill="var(--card)" stroke="var(--border)"/><rect x="74" y="18" width="44" height="7" rx="2" fill="${c}"/>${[0,1,2,3,4,5,6].map(r => `<rect x="74" y="${32 + r * 9}" width="${58 - (r % 3) * 9}" height="4" rx="2" fill="var(--idle)" opacity=".7"/>`).join('')}`);
    case 'image': { const warm = v2 ? '#f3c27a' : '#cfd8f0'; const lx = v2 ? 52 : 120; return box(`<rect width="207" height="104" fill="${warm}" opacity=".45"/><path d="M20 92 L70 62 L190 62 L190 92 Z" fill="#d9d3c7"/><rect x="40" y="18" width="150" height="46" fill="#fff" stroke="#bbb"/><rect x="40" y="18" width="150" height="9" fill="${c}"/><circle cx="${lx}" cy="44" r="9" fill="#3f4a6b"/><rect x="${lx + 14}" y="40" width="34" height="7" rx="2" fill="#3f4a6b"/><rect x="92" y="66" width="34" height="18" fill="#fff" stroke="#bbb"/>${v2 ? '<circle cx="60" cy="10" r="16" fill="#ffd27a" opacity=".55"/><circle cx="160" cy="10" r="16" fill="#ffd27a" opacity=".55"/>' : ''}`); }
    case '3d': return box(`<path d="M103 30 L168 58 L103 86 L38 58 Z" fill="#e6e2da" stroke="#bbb"/><path d="M38 58 L38 72 L103 100 L103 86 Z" fill="#cfc9be"/><path d="M168 58 L168 72 L103 100 L103 86 Z" fill="#b9b2a5"/><path d="M58 50 L58 22 L103 4 L148 22 L148 50" fill="#fff" stroke="#bbb"/><rect x="66" y="20" width="74" height="6" fill="${c}"/><text x="196" y="18" text-anchor="end" style="font-size:12px;fill:var(--mfg)">6×6m</text>`);
    case 'sheet': return box(`<rect x="18" y="10" width="171" height="84" rx="4" fill="var(--card)" stroke="var(--border)"/><rect x="18" y="10" width="171" height="13" rx="4" fill="#2f8a5f"/>${[0,1,2,3,4].map(r => `<line x1="18" x2="189" y1="${36 + r * 12}" y2="${36 + r * 12}" stroke="var(--border)"/>`).join('')}${[0,1,2].map(k => `<line x1="${60 + k * 40}" x2="${60 + k * 40}" y1="23" y2="94" stroke="var(--border)"/>`).join('')}${[22,34,16,40,28].map((h, k) => `<rect x="${150 + k * 7}" y="${88 - h}" width="5" height="${h}" fill="${c}" opacity=".8"/>`).join('')}<text x="24" y="33" style="font-size:10px;fill:var(--mfg)">${v2 ? '36㎡' : '54㎡'} · =SUM()</text>`);
    case 'video': return box(`<rect width="207" height="104" fill="#1d2751"/><circle cx="160" cy="24" r="40" fill="${c}" opacity=".55"/><circle cx="40" cy="90" r="36" fill="#4f46c8" opacity=".5"/><circle cx="103" cy="52" r="20" fill="rgba(255,255,255,.9)"/><path d="M97 42 L114 52 L97 62 Z" fill="#1d2751"/>`);
    case 'check': return box(`<rect x="44" y="10" width="119" height="84" rx="6" fill="var(--card)" stroke="var(--border)"/>${[0,1,2,3].map(r => `<path d="M56 ${28 + r * 17} l5 5 l9 -10" stroke="var(--ok)" stroke-width="3" fill="none" stroke-linecap="round"/><rect x="78" y="${26 + r * 17}" width="${66 - (r % 2) * 14}" height="6" rx="2" fill="var(--idle)" opacity=".7"/>`).join('')}`);
    case 'package': return box(`<rect x="50" y="22" width="107" height="72" rx="8" fill="var(--cap)"/><rect x="50" y="22" width="107" height="16" rx="8" fill="var(--cap)"/>${[0,1,2].map(k => `<rect x="${60 + k * 31}" y="46" width="25" height="18" rx="3" fill="var(--bg)" opacity=".85"/><rect x="${60 + k * 31}" y="68" width="25" height="18" rx="3" fill="var(--bg)" opacity=".6"/>`).join('')}<path d="M70 14 h67 l10 8 h-87z" fill="var(--cap)" opacity=".6"/>`);
    case 'share': return box(`<path d="M60 30 h30 l8 8 h50 v46 h-88 z" fill="${c}" opacity=".85"/>`);
    default: return box(`<rect x="70" y="20" width="67" height="64" rx="8" fill="${c}" opacity=".5"/>`);
  }
}

/* ---------- derive state at t ---------- */
function derive(t) {
  const s = { n: {}, members: {}, cap: null, capPa: 0, arts: {}, artOrder: [], flights: [], parts: [], human: null, say: null, sayPa: 0, chap: null, goal: null, formedPa: null, dissPa: null, memPa: null, memory: null, realStart: null, realNow: null, pop: null, agg: null, checks: null, resolved: {}, shared: null, show: null };
  for (const ev of EV) {
    if (ev.pa > t) break;
    if (ev.at) { s.realStart ??= Date.parse(ev.at); s.realNow = Date.parse(ev.at); }
    if (ev.say) { s.say = ev.say; s.sayPa = ev.pa; }
    if (ev.chapter) s.chap = ev.chapter;
    const N = id => (s.n[id] ||= { st: 'idle', pct: 0, prev: 0, pctPa: 0, note: '' });
    if (ev.nodeKind && ev.node) { N(ev.node).kind = ev.nodeKind; if (ev.nodeKindDerived) s.kindDerived = true; }
    switch (ev.type) {
      case 'goal.received': s.goal = ev; break;
      case 'organ.formed': if (!LAY) buildLayout(ev); s.formedPa = ev.pa; break;
      case 'member.joined': s.members[ev.member.id] = { ...ev.member, pa: ev.pa, idx: Object.keys(s.members).length }; break;
      case 'captain.elected': s.cap = ev.member; s.capPa = ev.pa; break;
      case 'assign': s.parts.push({ from: ev.from, to: ev.to, pa: ev.pa, text: ev.text, assign: true }); (ev.tasks || []).forEach(id => { const x = N(id); if (x.st === 'idle') x.note = '배정됨'; x.assigned = ev.pa; }); break;
      case 'node.started': { const x = N(ev.node); x.st = 'run'; x.prev = 0; x.pct = ev.rework ? 15 : 4; x.pctPa = ev.pa; x.note = ev.note || (ev.rework ? '고치는 중' : '진행 중'); x.rework = !!ev.rework; if (!ev.nodeKind) x.kind = null; break; }
      case 'node.progress': { const x = N(ev.node); x.prev = x.pct; x.pct = ev.pct ?? Math.min(92, (x.pct || 4) + (92 - (x.pct || 4)) * 0.3); x.pctPa = ev.pa; x.note = ev.note || x.note; break; }
      case 'node.done': { const x = N(ev.node); x.prev = x.pct; x.pct = 100; x.pctPa = ev.pa; x.st = 'done'; x.donePa = ev.pa; x.note = '완료'; break; }
      case 'node.failed': { const x = N(ev.node); x.st = 'need'; x.note = ev.why || ''; break; }
      case 'human.needed': { const x = N(ev.node); x.st = 'need'; x.note = '사람 확인 대기'; s.human = { pa: ev.pa }; s.pop = { at: ev.node, kind: 'ask', text: ev.ask, pa: ev.pa }; break; }
      case 'human.replied': { const x = N(ev.node); x.st = 'run'; x.note = '부분 수정 중'; s.human = { pa: s.human?.pa ?? ev.pa }; s.parts.push({ from: 'human', to: ev.node, pa: ev.pa, text: '', human: true }); s.pop = { at: 'human', kind: 'reply', text: ev.text, pa: ev.pa }; break; }
      case 'signal.sent': s.parts.push({ from: ev.from, to: ev.to, pa: ev.pa, text: ev.text, fix: ev.kind === 'fix' }); if (ev.kind === 'fix') s.fixPa = ev.pa; break;
      case 'handoff': s.parts.push({ from: ev.from, to: ev.to, pa: ev.pa, text: ev.text, art: ev.artifact }); break;
      case 'artifact.produced': { const a = ev.artifact; if (!s.arts[a.id]) s.artOrder.push(a.id); s.arts[a.id] = { ...a, node: ev.node, pa: ev.pa, slot: s.artOrder.indexOf(a.id) }; s.flights.push({ node: ev.node, pa: ev.pa, art: s.arts[a.id] }); const u = ev.showcase && showUrl(ev); if (u) s.show = { url: u, pa: ev.pa + 900, ms: showMs(ev), title: a.title }; break; }
      case 'verify': s.pop = { at: ev.node, kind: 'verify', checks: ev.checks, result: ev.result, pa: ev.pa }; break;
      case 'aggregate': s.agg = { ...ev, pa: ev.pa }; break;
      case 'consistency-check': s.checks = { list: ev.checks, pa: ev.pa, title: ev.title }; break;
      case 'conflict-resolved': s.resolved[ev.check] = { pa: ev.pa, text: ev.text }; break;
      case 'shared': s.shared = { ...ev, pa: ev.pa }; s.parts.push({ from: 'cap', to: 'shelf', pa: ev.pa, text: ev.text }); break;
      case 'organ.dissolved': s.dissPa = ev.pa; break;
      case 'memory.saved': s.memPa = ev.pa; s.memory = ev; break;
    }
  }
  return s;
}

/* node kinds (graph runner): badge on the running step */
const KIND = { llm: { l: 'LLM', c: '#6b4fd8' }, code: { l: '코드', c: '#4a5374' }, decision: { l: '판정', c: '#b5740d' }, verify: { l: '검증', c: '#2f8a5f' }, human: { l: '사람', c: '#1d2751' }, unit: { l: '단위', c: '#0f8b8d' }, autopsy: { l: '부검', c: '#b7811d' } };
/* ---------- render ---------- */
let lastArtSig = '';
function render(t) {
  const s = derive(t);
  $('proj').textContent = s.goal ? s.goal.project || s.goal.goal : '대기 중';
  const el = s.realStart != null ? Math.max(0, (s.realNow - s.realStart) / 1000) : 0;
  $('elapsed').innerHTML = `실제 경과<b>${String(Math.floor(el / 60)).padStart(2, '0')}:${String(Math.floor(el % 60)).padStart(2, '0')}</b>`;
  const say = s.say || IDLE_SAY; const k = s.say ? ease((t - s.sayPa) / 450) : 1;
  if ($('say').textContent !== say) $('say').textContent = say;
  $('say').style.opacity = k; $('say').style.transform = `translateY(${(1 - k) * 10}px)`;
  const lg = $('kinds'); if (lg) lg.innerHTML = '단계 종류 ' + ['llm', 'code', 'decision', 'verify', 'human'].map(k => `<b style="color:${KIND[k].c}">${KIND[k].l}</b>`).join(' · ') + (s.kindDerived ? ' <span>(유추)</span>' : '');
  $('chap').textContent = s.chap ? `${s.chap.n} · ${s.chap.title}` : '1 · 잠든 엘란들';
  // ambient sleeping Elans
  const gA = $('gAmb'); if (!gA.childNodes.length) AMB.forEach(a => S('circle', { r: a.r, fill: a.c, opacity: .35 }, gA));
  const used = {}; Object.values(s.members).forEach(m => used[m.idx] = 1);
  AMB.forEach((a, i) => { const p = ambPos(a, t), c = gA.childNodes[i]; c.setAttribute('cx', p.x); c.setAttribute('cy', p.y);
    let op = 0.18 + 0.17 * (0.5 + 0.5 * Math.sin(t / 900 + a.ph)); if (used[i]) op = 0; else if (s.formedPa != null) op *= 0.45; if (s.goal && s.formedPa == null) op = Math.min(.8, op + 0.4 * ease((t - s.goal.pa) / 800)); c.setAttribute('opacity', op); });
  showcase(s, t);
  if (!LAY) { renderShelf(s, t); return; }
  // membrane
  const mem = $('membrane');
  if (s.formedPa != null) { let sc = easeBack((t - s.formedPa) / 1300), op = ease((t - s.formedPa) / 700);
    if (s.dissPa != null) { const d = ease((t - s.dissPa) / 1400); sc *= 1 + 0.18 * d; op *= 1 - d; }
    let dstr = ''; for (let i = 0; i <= 96; i++) { const th = i / 96 * Math.PI * 2, w = 1 + 0.018 * Math.sin(3 * th + t / 700) + 0.012 * Math.sin(5 * th - t / 520); dstr += (i ? 'L' : 'M') + (LAY.cx + Math.cos(th) * LAY.rx * w * sc).toFixed(1) + ' ' + (LAY.cy + Math.sin(th) * LAY.ry * w * sc).toFixed(1); }
    mem.setAttribute('d', dstr + 'Z'); mem.setAttribute('opacity', op); } else mem.setAttribute('opacity', 0);
  const D = s.dissPa != null ? ease((t - s.dissPa) / 1500) : 0;
  const pos = {};
  const place = m => { const target = m.dept ? LAY.spot[m.dept] : LAY.cap; const a = ambPos(AMB[m.idx % AMB.length], m.pa); const k = easeBack((t - m.pa) / 1400); return { x: lerp(lerp(a.x, target.x, k), LAY.cx, D), y: lerp(lerp(a.y, target.y, k), LAY.cy, D), k: clamp((t - m.pa) / 400, 0, 1) }; };
  const byDept = {}; let capM = null; Object.values(s.members).forEach(m => { if (m.dept) byDept[m.dept] = m; else capM = m; });
  for (const d of LAY.dk) {
    const C = CELL[d], m = byDept[d]; const sp = document.getElementById('sp-' + d);
    if (!m) { C.g.setAttribute('opacity', 0); sp.setAttribute('opacity', 0); continue; }
    const p = place(m); pos[d] = p; if (m.id) pos[m.id] = p;
    const ids = tasksOf(d), st = ids.map(id => (s.n[id] || {}).st || 'idle');
    const agg = st.includes('need') ? 'need' : st.includes('run') ? 'run' : st.every(x => x === 'done') ? 'done' : 'idle';
    const breath = agg === 'run' ? 1 + 0.04 * Math.sin(t / 260) : 1;
    C.g.setAttribute('transform', `translate(${p.x},${p.y}) scale(${(0.4 + 0.6 * p.k) * breath * (1 - 0.75 * D)})`); C.g.setAttribute('opacity', p.k * (1 - D));
    const pct = ids.reduce((a, id) => { const x = s.n[id] || { pct: 0, prev: 0, pctPa: 0 }; return a + lerp(x.prev ?? 0, x.pct, ease((t - (x.pctPa || 0)) / 700)); }, 0) / ids.length;
    C.ring.setAttribute('stroke-dasharray', `${pct} 100`);
    const lastDone = Math.max(...ids.map(id => (s.n[id] || {}).donePa || 0)); const dk = agg === 'done' ? ease((t - lastDone) / 500) : 0;
    C.body.setAttribute('fill', agg === 'done' ? C.c : 'var(--card)'); C.body.setAttribute('fill-opacity', agg === 'done' ? 0.25 + 0.65 * dk : 1);
    C.body.setAttribute('stroke-dasharray', agg === 'idle' && !ids.some(id => (s.n[id] || {}).assigned) ? '7 7' : 'none');
    C.nuc.setAttribute('opacity', 1 - dk); C.chk.setAttribute('opacity', dk);
    C.dot.setAttribute('fill', { idle: 'var(--idle)', run: 'var(--run)', need: 'var(--red)', done: 'var(--ok)' }[agg]);
    C.dot.setAttribute('r', agg === 'need' ? 11 + 3 * Math.abs(Math.sin(t / 300)) : 11);
    let h = agg === 'run' ? 0.12 + 0.08 * Math.sin(t / 260) : 0;
    const lf = s.flights.filter(f => LAY.nodes[f.node]?.dept === d).pop(); if (lf && t - lf.pa < 900) h = Math.max(h, 0.5 * (1 - (t - lf.pa) / 900));
    const fixHit = s.fixPa && s.parts.find(q => q.fix && q.to === m.id) && t - s.fixPa > 900 && t - s.fixPa < 3400; C.halo.setAttribute('fill', fixHit ? 'var(--red)' : C.c); if (fixHit) h = Math.max(h, 0.3);
    C.halo.setAttribute('opacity', h);
    ids.forEach(id => { const x = s.n[id] || { st: 'idle' }, r = C.rows[id]; r.dt.setAttribute('fill', { idle: 'var(--idle)', run: 'var(--run)', need: 'var(--red)', done: 'var(--ok)' }[x.st]); r.tx.style.opacity = x.st === 'idle' && !x.assigned ? .5 : 1;
      const kd = x.st === 'run' && x.kind ? KIND[x.kind] : null; r.nk.textContent = kd ? kd.l + '  ' : ''; r.nk.setAttribute('fill', kd ? kd.c : 'var(--mfg)'); r.nn.textContent = x.st === 'done' ? '완료' : (x.note || ''); });
    const assigned = ids.some(id => (s.n[id] || {}).assigned != null && t - s.n[id].assigned > 900);
    sp.setAttribute('opacity', (1 - D) * p.k); sp.setAttribute('stroke', assigned ? C.c : 'var(--edge)'); sp.setAttribute('stroke-opacity', assigned ? 0.45 : 1); sp.setAttribute('stroke-dasharray', assigned ? 'none' : '6 8');
  }
  if (capM) { const p = place(capM); pos.cap = p; pos[capM.id] = p; const ck = s.cap ? ease((t - s.capPa) / 700) : 0;
    CAPG.g.setAttribute('transform', `translate(${p.x},${p.y}) scale(${(0.4 + 0.6 * p.k) * (1 - 0.75 * D)})`); CAPG.g.setAttribute('opacity', p.k * (1 - D));
    CAPG.pill.setAttribute('opacity', ck); CAPG.halo.setAttribute('opacity', ck * (0.35 + 0.25 * Math.sin(t / 420))); CAPG.halo.setAttribute('r', 78 + 6 * Math.sin(t / 420)); }
  else CAPG.g.setAttribute('opacity', 0);
  $('gHuman').setAttribute('opacity', (s.human ? ease((t - s.human.pa) / 600) : 0) * (1 - D));
  // particles: assignments out, results in, signals
  const gP = $('gPart'); gP.innerHTML = '';
  const at = id => id === 'human' ? LAY.human : id === 'shelf' ? { x: 1418, y: 300 } : pos[id] || (LAY.nodes[id] && pos[LAY.nodes[id].dept]) || (id === 'cap' ? pos.cap : null);
  for (const q of s.parts) {
    const f = (t - q.pa) / 1300; if (f < 0 || f > 1.25) continue;
    const a = at(q.from), b = at(q.to); if (!a || !b) continue;
    const fromDept = LAY.nodes[q.from]?.dept || s.members[q.from]?.dept;
    const col = q.fix ? 'var(--red)' : q.human ? 'var(--fg)' : (q.from === 'cap' || s.members[q.from]?.role === 'captain') ? 'var(--cap)' : deptColor(fromDept);
    const pth = S('path', { d: anyCurve(a, b), fill: 'none', stroke: col, 'stroke-opacity': 0.3 * (1 - clamp(f - 1, 0, .25) * 4), 'stroke-width': q.assign ? 4 : 3 }, gP);
    const L = pth.getTotalLength(), pt = pth.getPointAtLength(L * ease(Math.min(f, 1)));
    if (f <= 1) { if (q.art) S('rect', { x: pt.x - 16, y: pt.y - 12, width: 32, height: 24, rx: 4, fill: 'var(--card)', stroke: col, 'stroke-width': 3 }, gP);
      else if (q.assign) { const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI; S('path', { d: 'M-14 -11 L14 0 L-14 11 Z', fill: col, transform: `translate(${pt.x},${pt.y}) rotate(${ang})` }, gP); }
      else { S('circle', { cx: pt.x, cy: pt.y, r: 17, fill: col, opacity: .25, filter: 'url(#glow)' }, gP); S('circle', { cx: pt.x, cy: pt.y, r: 9, fill: col }, gP); } }
    if (q.text && f < 1.1) { const mp = pth.getPointAtLength(L * 0.55); const tx = S('text', { x: mp.x, y: mp.y - 18, 'text-anchor': 'middle', style: `font-size:18px;font-weight:700;fill:${q.fix ? 'var(--red)' : 'var(--fg)'};paint-order:stroke;stroke:var(--bg);stroke-width:7px`, opacity: clamp(Math.min(f * 4, (1.1 - f) * 6), 0, 1) }, gP); tx.textContent = q.text; }
  }
  // popovers (ask · reply · verify) + consistency checklist
  const gO = $('gPop'); gO.innerHTML = '';
  if (s.pop && t - s.pop.pa < 4200 && D === 0) { const po = s.pop, fk = clamp(Math.min((t - po.pa) / 300, (4200 - (t - po.pa)) / 400), 0, 1); const an = at(po.at);
    if (an) { const lines = po.kind === 'verify' ? po.checks.map(c => `${c.ok ? '✓' : '✗'}  ${c.label}`) : [po.text];
      const head = po.kind === 'ask' ? '사람 차례' : po.kind === 'reply' ? '사람의 말' : po.result === 'pass' ? '검증 — 통과' : '검증 — 미충족';
      popBox(gO, an, head, lines, po.kind === 'ask' || po.result === 'fail', fk, po.at === 'human', po.kind === 'ask'); } }
  if (s.checks && D === 0) {
    const ck = s.checks, fk = ease((t - ck.pa) / 300); const x0 = 455, y0 = 496, w = 520, LH = 31;
    const g = S('g', { opacity: fk }, gO);
    S('rect', { x: x0, y: y0, width: w, height: 44 + ck.list.length * LH, rx: 14, fill: 'var(--card)', stroke: 'var(--border)', 'stroke-width': 2 }, g);
    const hd = S('text', { x: x0 + 16, y: y0 + 27, style: 'font-size:17px;font-weight:700;fill:var(--mfg)' }, g); hd.textContent = ck.title || '교차 확인 · 검증 단계';
    ck.list.forEach((c, i) => { const on = t - ck.pa > 500 + i * 600; const y = y0 + 60 + i * LH; const res = s.resolved[c.id];
      const col = !on ? 'var(--idle)' : c.ok ? 'var(--ok)' : 'var(--red)';
      S('circle', { cx: x0 + 26, cy: y - 7, r: 10, fill: col, opacity: on ? 1 : .4 }, g);
      if (on && c.ok) S('path', { d: `M${x0 + 21} ${y - 7} l4 4 l7 -8`, stroke: '#fff', 'stroke-width': 2.5, fill: 'none' }, g);
      const tx = S('text', { x: x0 + 46, y, style: `font-size:19px;font-weight:600;fill:${on && !c.ok ? 'var(--red)' : 'var(--fg)'}` }, g); tx.textContent = c.label + (on && !c.ok && c.detail ? ` — ${c.detail}` : '');
      if (res && !c.ok && t - res.pa >= 0) { const r2 = S('text', { x: x0 + w - 14, y, 'text-anchor': 'end', style: 'font-size:16px;font-weight:700;fill:var(--ok)' }, g); r2.textContent = '해결'; } });
  }
  // aggregation: parts snap into one package over the captain
  renderPackage(s, t, D);
  const sp = $('spark');
  if (s.dissPa != null) { const k1 = ease((t - s.dissPa - 900) / 700), k2 = s.memPa != null ? ease((t - s.memPa) / 1200) : 0;
    sp.setAttribute('r', 22 * k1 * (1 - 0.3 * k2) + 3 * Math.sin(t / 200) * k1); sp.setAttribute('cx', lerp(LAY.cx, 1300, k2)); sp.setAttribute('cy', lerp(LAY.cy, 660, k2)); } else sp.setAttribute('r', 0);
  renderShelf(s, t); renderRibbon(s, t); renderEnd(s, t);
}
function popBox(g0, an, head, lines, alert, fk, human, ask) {
  const w = Math.max(250, ...lines.map(l => l.length * 20 + 44)), h = 48 + lines.length * 32;
  let bx = an.x - w / 2, by = an.y - 96 - h; if (human) { bx = an.x - w + 40; by = an.y + 70; }
  bx = clamp(bx, 30, 1395 - w); by = Math.max(100, by);
  const g = S('g', { opacity: fk }, g0);
  S('rect', { x: bx, y: by, width: w, height: h, rx: 14, fill: 'var(--card)', stroke: alert ? 'var(--red)' : 'var(--border)', 'stroke-width': 2 }, g);
  const hd = S('text', { x: bx + 18, y: by + 30, style: 'font-size:17px;font-weight:700;fill:var(--mfg)' }, g); hd.textContent = head;
  if (ask) S('circle', { cx: bx + w - 22, cy: by + 24, r: 8, fill: 'var(--red)' }, g);
  lines.forEach((l, i) => { const tx = S('text', { x: bx + 18, y: by + 64 + i * 32, style: `font-size:22px;font-weight:600;fill:${l.startsWith('✗') ? 'var(--red)' : l.startsWith('✓') ? 'var(--ok)' : 'var(--fg)'}` }, g); tx.textContent = l; });
}
let pkgSig = '';
function renderPackage(s, t, D) {
  const box = $('pkg'); const a = s.agg;
  const pkgArt = s.arts.pkg; const endPa = pkgArt ? pkgArt.pa : Infinity;
  if (!a || t > endPa + 200 || D > 0) { box.style.display = 'none'; return; }
  box.style.display = 'block'; box.style.opacity = ease((t - a.pa) / 400);
  const sig = a.parts.join(',') + Object.values(s.arts).map(x => x.version || 1).join('');
  if (sig !== pkgSig) { pkgSig = sig; box.querySelectorAll('.tile').forEach(e => e.remove());
    a.parts.forEach((id, i) => { const art = s.arts[id]; if (!art) return; const e = document.createElement('div'); e.className = 'tile'; e.dataset.i = i; e.dataset.id = id; e.innerHTML = thumb(art, deptColor(LAY.nodes[art.node]?.dept)); box.appendChild(e); }); }
  box.querySelectorAll('.tile').forEach(e => { const i = +e.dataset.i, art = s.arts[e.dataset.id]; const tx = 10 + (i % 3) * 122, ty = 50 + Math.floor(i / 3) * 90;
    const sl = SLOTS[art.slot]; const fx = sl.x - 525, fy = sl.y - 250; const k = ease((t - a.pa - 300 - i * 260) / 700);
    e.style.transform = `translate(${lerp(fx, tx, k)}px,${lerp(fy, ty, k)}px) scale(${lerp(0.9, 1, k)})`; e.style.left = '0px'; e.style.top = '0px'; });
}
function showcase(s, t) {
  const box = $('show'), v = $('showV');
  const SM = s.show?.ms || SHOW_MS;
  if (!s.show || t < s.show.pa || t > s.show.pa + SM) { box.style.display = 'none'; if (!v.paused) v.pause(); return; }
  box.style.display = 'flex'; box.style.opacity = clamp(Math.min((t - s.show.pa) / 400, (s.show.pa + SM - t) / 400), 0, 1);
  if (v.getAttribute('src') !== s.show.url) v.setAttribute('src', s.show.url);
  const want = (t - s.show.pa) / 1000; if (Math.abs(v.currentTime - want) > 0.35) { try { v.currentTime = want; } catch (e) {} }
  if (playing && v.paused) { v.muted = false; v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); } if (!playing && !v.paused) v.pause();
}
function renderShelf(s, t) {
  const vis = Object.values(s.arts).filter(a => t >= a.pa + 900);
  const sig = vis.map(a => a.id + (a.version || 1)).join('|') + document.documentElement.dataset.theme;
  $('shelfN').textContent = `${vis.length}개`;
  if (sig !== lastArtSig) { lastArtSig = sig; const box = $('slots'); box.querySelectorAll('.card').forEach(e => e.remove());
    for (const a of vis) { const sl = SLOTS[a.slot]; if (!sl) continue; const c = a.kind === 'package' ? 'var(--cap)' : deptColor(LAY.nodes[a.node]?.dept);
      const e = document.createElement('div'); e.className = 'card'; e.dataset.pa = a.pa; e.style.left = sl.x - 1418 + 'px'; e.style.top = sl.y - 104 + 'px'; if (a.kind === 'package') e.style.borderColor = 'var(--cap)';
      e.innerHTML = `<div class="th">${thumb(a, c)}${(a.version || 1) > 1 ? '<span class="v2">수정본</span>' : ''}</div><div class="bar" style="background:${c}"></div><div class="t">${esc(a.title)}</div><div class="s">${esc(a.sub || '')}</div>`;
      e.onclick = () => openLight(a); box.appendChild(e); } }
  $('slots').querySelectorAll('.card').forEach(e => { const k = easeBack((t - +e.dataset.pa - 900) / 500); e.style.transform = `scale(${0.85 + 0.15 * k})`; });
  const gh = $('ghosts'); gh.innerHTML = ''; if (!LAY) return;
  for (const f of s.flights) { const k = (t - f.pa) / 900; if (k < 0 || k > 1) continue; const from = f.node === 'cap' ? LAY.cap : LAY.spot[LAY.nodes[f.node]?.dept]; const sl = SLOTS[f.art.slot]; if (!from || !sl) continue;
    const e = ease(k), x = lerp(from.x - 103, sl.x, e), y = lerp(from.y - 52, sl.y, e) - Math.sin(Math.PI * e) * 120;
    const d = document.createElement('div'); d.className = 'ghost'; d.style.left = x + 'px'; d.style.top = y + 'px'; d.style.transform = `scale(${lerp(0.35, 1, e)})`; d.style.transformOrigin = 'top left'; d.innerHTML = thumb(f.art, f.node === 'cap' ? 'var(--cap)' : deptColor(LAY.nodes[f.node]?.dept)); gh.appendChild(d); }
}
function renderRibbon(s, t) {
  const paint = (ch, st, c) => { if (!ch) return; ch.style.background = st === 'done' ? c : 'transparent'; ch.style.color = st === 'done' ? (c === 'var(--cap)' ? 'var(--bg)' : '#fff') : 'var(--fg)'; ch.style.opacity = st === 'idle' ? .55 : 1; ch.firstChild.style.background = st === 'done' ? (c === 'var(--cap)' ? 'var(--bg)' : '#fff') : { idle: 'var(--idle)', run: 'var(--run)', need: 'var(--red)' }[st]; };
  for (const id of LAY.order) paint(document.getElementById('chip-' + id), (s.n[id] || {}).st || 'idle', deptColor(LAY.nodes[id].dept));
  for (const d of LAY.dk) { const ids = tasksOf(d), done = ids.filter(id => (s.n[id] || {}).st === 'done').length; const tr = document.getElementById('trk-' + d); if (tr) tr.style.width = (ids.length ? done / ids.length * 100 : 0) + '%'; const cn = document.getElementById('cnt-' + d); if (cn) cn.textContent = `${done} / ${ids.length}`; }
  const allOk = s.checks && s.checks.list.every(c => c.ok) && t - s.checks.pa > 500 + s.checks.list.length * 600;
  if (LAY.capDept) { const ids = tasksOf(LAY.capDept); ids.forEach(id => paint(document.getElementById('chip-' + id), (s.n[id] || {}).st || 'idle', 'var(--cap)')); const cd = ids.filter(id => (s.n[id] || {}).st === 'done').length; $('trk-cap').style.width = (ids.length ? cd / ids.length * 100 : 0) + '%'; $('cnt-cap').textContent = `${cd} / ${ids.length}`; return; }
  const capSt = { agg: s.agg ? (s.arts.pkg ? 'done' : 'run') : 'idle', cc: s.checks ? (allOk ? 'done' : s.checks.list.some(c => !c.ok) ? 'need' : 'run') : 'idle', share: s.shared ? 'done' : 'idle' };
  Object.entries(capSt).forEach(([k, st]) => paint(document.getElementById('chip-cap-' + k), st, 'var(--cap)'));
  const cd = Object.values(capSt).filter(x => x === 'done').length; $('trk-cap').style.width = cd / 3 * 100 + '%'; $('cnt-cap').textContent = `${cd} / 3`;
}
function renderEnd(s, t) {
  const box = $('end'); if (s.memPa == null || t < s.memPa + 2600) { box.style.display = 'none'; return; }
  box.style.display = 'flex'; box.style.opacity = ease((t - s.memPa - 2600) / 600);
  const st = s.memory.stats || {}; const el = Math.round((s.realNow - s.realStart) / 1000);
  $('endNums').innerHTML = [[`${Math.floor(el / 60)}분 ${el % 60}초`, '실제 걸린 시간'], [st.elans ?? '—', '함께 일한 엘란'], [st.artifacts ?? Object.keys(s.arts).length, st.checks ? '만든 파일' : '결과물'], [st.humanTouches ?? '—', '사람 손'], st.checks ? [st.checks, '교차 확인 통과'] : [st.selfFixes ?? '—', '스스로 고친 곳']].map(([v, l]) => `<div><b>${esc(v)}</b>${esc(l)}</div>`).join('');
  $('endLes').innerHTML = `<span style="color:var(--mfg)">남긴 기록 · </span>${esc(s.memory.lesson || '')} <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:var(--red);margin-left:6px"></span>`;
}
function openLight(a) { const L = $('light'); const u = a.url || (a.kind === 'video' && Q.get('promo')); if (u && /\.(mp4|webm)$/i.test(u)) L.innerHTML = `<video src="${esc(u)}" controls autoplay></video>`; else if (u && /\.(png|jpe?g|webp|gif)$/i.test(u)) L.innerHTML = `<img src="${esc(u)}">`; else if (u) { open(u, '_blank'); return; } else return; L.style.display = 'flex'; }
if ($('light')) $('light').onclick = () => { $('light').style.display = 'none'; $('light').innerHTML = ''; };

/* ---------- player ---------- */
let T = 0, playing = false, speed = 1, lastNow = 0;
function seek(ms) { T = clamp(ms, 0, Math.max(DUR, T)); render(T); syncUI(); }
function syncUI() { if (!$('scrub')) return; $('scrub').value = DUR ? Math.round(T / DUR * 1000) : 0; const f = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`; $('tm').textContent = `${f(T)} / ${f(DUR)}`; $('bPlay').textContent = playing ? '⏸ 멈춤' : '▶ 재생'; }
function loop(now) { if (playing) { T += (now - lastNow) * speed; if (!live && T >= DUR) { T = DUR; playing = false; } render(T); syncUI(); } lastNow = now; requestAnimationFrame(loop); }
const chapters = () => EV.filter(e => e.chapter).map(e => e.pa);
function banner(msg, ms = 5000) { const b = $('banner'); b.textContent = msg; b.style.display = 'block'; clearTimeout(b._t); b._t = setTimeout(() => b.style.display = 'none', ms); }
function useLog(j) { const list = Array.isArray(j) ? j : j.events; EV = list.slice().sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)); schedule(EV); $('mode').querySelector('span').textContent = j.rehearsal ? '녹화 재생 · 예행' : '녹화 재생 · 실제 런'; }
async function loadLog(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); const j = await r.json(); useLog(j); return j; }

/* live: GET <live>?after=<seq> → { events:[…], done:bool }. A new event lands at max(now, last+gap) on the virtual clock. */
async function startLive(url) {
  live = true; $('mode').classList.add('live'); $('mode').querySelector('span').textContent = 'LIVE'; playing = true; let fails = 0;
  for (;;) {
    try { const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}after=${liveSeq}`, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status);
      const j = await r.json(); fails = 0;
      for (const ev of j.events || []) { if ((ev.seq ?? 0) <= liveSeq) continue; liveSeq = ev.seq; const prev = EV[EV.length - 1]; ev.pa = Math.max(T + 150, prev ? prev.pa + (prev.say ? dwell(prev) * 0.8 : 420) : T + 300); EV.push(ev); DUR = ev.pa + dwell(ev); }
      if (j.done) { live = false; $('mode').classList.remove('live'); $('mode').querySelector('span').textContent = '라이브 끝 · 다시 보기 가능'; DUR = (EV[EV.length - 1]?.pa ?? 0) + 8000; return; }
    } catch (e) { fails++;
      if (!EV.length && fails >= 3) { banner('라이브 연결 실패 — 녹화본으로 재생합니다', 6000); live = false; $('mode').classList.remove('live'); await loadLog(Q.get('log') || 'events-real2.json'); seek(0); playing = true; return; }
      if (EV.length) banner('라이브 연결이 잠시 끊겼습니다 — 다시 잇는 중', 2500); }
    await new Promise(r => setTimeout(r, 1000));
  }
}
window.ORGAN = { load: useLog, seek: ms => { T = ms; render(T); }, duration: () => DUR, play: () => { playing = true; }, pause: () => { playing = false; }, chapters, events: () => EV };

if ($('ctl')) {
  $('bPlay').onclick = () => { playing = !playing; syncUI(); };
  $('bRestart').onclick = () => seek(0);
  $('bNext').onclick = () => { const c = chapters().find(p => p > T + 50); if (c != null) seek(c - 200); };
  $('bPrev').onclick = () => { const c = chapters().filter(p => p < T - 600).pop(); seek(c != null ? c - 200 : 0); };
  $('scrub').oninput = e => seek(e.target.value / 1000 * DUR);
  $('speed').onchange = e => speed = +e.target.value;
  $('bTheme').onclick = () => { const r = document.documentElement; r.dataset.theme = r.dataset.theme === 'dark' ? 'light' : 'dark'; render(T); };
  $('bFull').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  addEventListener('keydown', e => { if (e.key === ' ') { e.preventDefault(); $('bPlay').click(); } else if (e.key === 'ArrowRight') $('bNext').click(); else if (e.key === 'ArrowLeft') $('bPrev').click(); else if (e.key === 'r') $('bRestart').click(); else if (e.key === 't') $('bTheme').click(); else if (e.key === 'f') $('bFull').click(); else if ('1234'.includes(e.key)) { speed = [0.5, 1, 2, 4][+e.key - 1]; $('speed').value = speed; } });
  let idleT; addEventListener('mousemove', () => { $('ctl').classList.remove('hide'); clearTimeout(idleT); idleT = setTimeout(() => $('ctl').classList.add('hide'), 2500); });
}
if (!window.ORGAN_EXTERNAL) (async () => {
  try { if (window.ORGAN_INLINE) useLog(window.ORGAN_INLINE); else if (Q.get('live')) startLive(Q.get('live')); else { await loadLog(Q.get('log') || 'events-real2.json'); if (Q.get('autoplay')) playing = true; } }
  catch (e) { banner('로그를 읽지 못했습니다: ' + e.message, 9000); }
  T = +(Q.get('t') || 0); render(T); syncUI(); requestAnimationFrame(n => { lastNow = n; loop(n); });
})();
