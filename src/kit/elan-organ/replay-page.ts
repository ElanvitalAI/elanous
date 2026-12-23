// A recording is the source of truth; missing metadata is never inferred.
import { redactSecretText } from '../../debug/secret-redaction.js';
type Row = Record<string, unknown>;
const obj = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {};
const str = (v: unknown): string => typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
const known = new Set(['goal.received','organ.formed','member.joined','member.left','captain.elected','assign','node.started','node.progress','node.done','node.failed','artifact.produced','signal.sent','organ.dissolved','memory.saved','human.input','human.needed','human.joined','human.replied','human.refused','human.answered','human.timeout','aggregate','consistency-check','conflict-resolved','captain.decomposed']);

export function replayModel(events: readonly Row[]) {
  const members = new Map<string, { id: string; label: string; role: string; color: string; brain: string; model: string; body: string }>();
  const units = new Map<string, { id: string; title: string; pr: string }>();
  let depts: Row = {}; let runId = ''; let organ = ''; let generation = ''; let humanInputs = 0; let recordedTouches: number | null = null;
  // organ-event@1 seq is the recording order; preserve legacy input order when seq is absent.
  const ordered = events.every(e => typeof e.seq === 'number' && Number.isFinite(e.seq))
    ? [...events].sort((a, b) => (a.seq as number) - (b.seq as number)) : events;
  const frames = ordered.map(e => {
    runId ||= str(e.runId ?? e.run_id); organ ||= str(e.organ); generation ||= str(e.gen);
    if (e.type === 'organ.formed') {
      depts = obj(e.depts);
      if (Array.isArray(e.nodes)) for (const n of e.nodes) { const u = obj(n); const id = str(u.id); if (id) units.set(id, { id, title: str(u.label ?? u.title), pr: str(u.pr) }); }
    }
    if (e.type === 'member.joined') {
      const m = obj(e.member); const id = str(m.id); const d = obj(depts[str(m.dept)]);
      if (id) members.set(id, { id, label: str(d.label ?? m.name ?? id), role: str(m.dept ?? m.role), color: str(d.color), brain: '', model: '', body: str(m.body) });
    }
    const m = members.get(str(e.elan ?? e.to)); const brain = obj(e.brain);
    if (m) { m.brain ||= str(brain.route ?? e.brain); m.model ||= str(brain.model ?? e.model); m.body ||= str(e.body); }
    const u = units.get(str(e.node)); if (u && e.pr != null) u.pr = str(e.pr);
    if (e.type === 'human.input' || e.type === 'human.replied' || e.type === 'human.answered') humanInputs++;
    if (e.type === 'memory.saved' && typeof obj(e.stats).humanTouches === 'number') recordedTouches = obj(e.stats).humanTouches as number;
    const type = str(e.type); const kind = str(e.kind);
    const checks = Array.isArray(e.checks) ? e.checks : [];
    const verification = type === 'consistency-check' ? (checks.some(c => obj(c).ok === false) ? false : checks.length > 0 && checks.every(c => obj(c).ok === true) ? true : null) : type === 'node.done' && e.node === 'verify' ? (obj(e.result).ok === true ? true : obj(e.result).ok === false ? false : null) : undefined;
    return { type: known.has(type) ? type : 'unknown event', at: str(e.at), from: str(e.from), to: str(e.to ?? e.elan), text: str(e.say ?? e.text ?? e.note), action: type === 'assign' ? 'handoff' : type === 'signal.sent' && /refus/i.test(kind) ? 'refusal' : verification === true ? 'check' : verification === false ? 'check-failed' : verification === null ? 'check-unknown' : '' };
  });
  return { summary: { runId, organ, generation, members: [...members.values()], units: [...units.values()], humanInputs, humanTouches: recordedTouches, recordedTouches, eventCount: events.length }, frames };
}

function sanitize(value: unknown, key = ''): unknown {
  if (/(?:authorization|cookie|token|api[_-]?key|private[_-]?key|secret|password|credential)/i.test(key)) return '[redacted]';
  if (typeof value === 'string') return redactSecretText(value)
    // A cookie header carries the whole session: everything to the end of its line goes.
    .replace(/\b((?:set-)?cookie)\s*[:=][^\r\n]+/gi, '$1=[redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/(?:~|\$HOME|\$\{HOME\})\/[^\s"'<>]+/g, '[path]')
    .replace(/(?:\/Users\/|\/home\/)[^\s"'<>]+|[A-Za-z]:\\Users\\[^\s"'<>]+/gi, '[path]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi, '[redacted]')
    .replace(/\b(?:authorization\s*[:=]\s*)?Basic\s+[^\s,;"'<>]+/gi, '[redacted]')
    .replace(/\b(?:Bearer\s+[^\s"'<>]+|(?:sk|gh[pousr]|github_pat|hf|xox[baprs])[-_][A-Za-z0-9_-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gi, '[redacted]')
    .replace(/\b(token|api[_-]?key|private[_-]?key|secret|password|credential)\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;"'<>]+)/gi, '$1=[redacted]');
  if (Array.isArray(value)) return value.map(v => sanitize(v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [sanitize(k) as string, sanitize(v,k)]));
  return value;
}

export function renderReplayPage(events: readonly Row[]): string {
  const recording = sanitize(events) as Row[];
  const data = JSON.stringify({ recording, ...replayModel(recording) }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Replay · Made with Elanous</title><style>
body{font:16px system-ui,sans-serif;background:#101927;color:#edf3ff;margin:0;padding:2rem;line-height:1.5}main{max-width:1100px;margin:auto}h1{margin-bottom:.2rem}button,select{font:inherit;padding:.5rem;background:#26394f;color:white;border:1px solid #71849b;border-radius:.4rem}button{cursor:pointer}.tiles{position:relative;display:flex;flex-wrap:wrap;gap:1rem;margin:2rem 0}.tiles svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}.tile{border:2px solid #71849b;border-radius:.7rem;padding:1rem;min-width:10rem}.active{outline:3px solid white}.refusal{animation:shake .3s 2}@keyframes shake{25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}@media(prefers-reduced-motion:reduce){.refusal{animation:none}}#event{min-height:4rem;border-left:4px solid #82b8ff;padding:1rem;background:#1c2b3d}table{border-collapse:collapse;width:100%;margin-bottom:1rem}td,th{padding:.5rem;border-bottom:1px solid #46566b;text-align:left}footer{margin-top:3rem;color:#b8c7d9}
</style></head><body><main><h1>Replay</h1><p>Recorded organ events</p><button id="play">Play</button> <label>Speed <select id="speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select></label><p id="position"></p><div class="tiles" id="tiles"><svg id="arrows" aria-hidden="true"></svg></div><div id="event" aria-live="polite"></div><h2>Run summary</h2><div id="summary"></div><footer data-elanous-made-with-badge="true">Made with Elanous</footer></main><script id="recording" type="application/json">${data}</script><script>
const data=JSON.parse(document.getElementById('recording').textContent), s=data.summary, frames=data.frames; let index=-1,timer=null;
const el=id=>document.getElementById(id), text=(tag,value)=>{const x=document.createElement(tag);x.textContent=value||'Not recorded';return x};
for(const m of s.members){const tile=document.createElement('div');tile.className='tile';tile.dataset.id=m.id;if(/^#[0-9a-f]{3,8}$/i.test(m.color))tile.style.borderColor=m.color;tile.append(text('strong',m.label),text('div',m.role));el('tiles').append(tile)}
function table(headers,rows){const t=document.createElement('table'),tr=document.createElement('tr');headers.forEach(x=>tr.append(text('th',x)));t.append(tr);rows.forEach(row=>{const r=document.createElement('tr');row.forEach(x=>r.append(text('td',x)));t.append(r)});return t}
el('summary').append(text('p','Run: '+(s.runId||'Not recorded')+' · Organ: '+(s.organ||'Not recorded')+' · Generation: '+(s.generation||'Not recorded')),text('p','Human hands: '+(s.humanTouches === null ? 'Not recorded' : s.humanTouches)+'/'+s.eventCount+' (recorded touches / all recorded events)'),text('p','Human input events: '+s.humanInputs+' / '+s.eventCount+' (input events / all recorded events)'),table(['Member','Role','Body','Brain','Model'],s.members.map(m=>[m.label,m.role,m.body,m.brain,m.model])),table(['Unit','Title','Result PR'],s.units.map(u=>[u.id,u.title,u.pr])));
function show(){const f=frames[index];const svg=el('arrows');svg.replaceChildren();if(f&&f.from&&f.to){const tiles=[...document.querySelectorAll('.tile')],a=tiles.find(t=>t.dataset.id===f.from),b=tiles.find(t=>t.dataset.id===f.to);if(a&&b&&a!==b){const base=el('tiles').getBoundingClientRect(),x=a.getBoundingClientRect(),y=b.getBoundingClientRect(),line=document.createElementNS('http:'+'//www.w3.org/2000/svg','line');line.setAttribute('x1',String(x.left-base.left+x.width/2));line.setAttribute('y1',String(x.top-base.top+x.height/2));line.setAttribute('x2',String(y.left-base.left+y.width/2));line.setAttribute('y2',String(y.top-base.top+y.height/2));line.setAttribute('stroke','#82b8ff');line.setAttribute('stroke-width','4');svg.append(line);const arrow=document.createElementNS('http:'+'//www.w3.org/2000/svg','text');arrow.setAttribute('x',String(y.left-base.left+y.width/2));arrow.setAttribute('y',String(y.top-base.top+y.height/2));arrow.setAttribute('fill','#fff');arrow.textContent='➤';svg.append(arrow)}}document.querySelectorAll('.tile').forEach(t=>{t.classList.remove('active','refusal');if(f&&(t.dataset.id===f.from||t.dataset.id===f.to)){t.classList.add('active');if(f.action==='refusal'&&t.dataset.id===f.to)t.classList.add('refusal')}});el('position').textContent=(index+1)+' / '+frames.length;el('event').textContent=f?[(f.action==='check'?'✓ ':f.action==='check-failed'?'✗ Verification failed · ':f.action==='check-unknown'?'Verification result not recorded · ':''),f.type, f.from&&f.to?' · '+f.from+' → '+f.to:'',f.text?' · '+f.text:''].join(''):'Ready to replay'}
function pause(){clearTimeout(timer);timer=null;el('play').textContent='Play'}function tick(){if(index>=frames.length-1){pause();return}index++;show();timer=setTimeout(tick,1000/Number(el('speed').value))}el('play').onclick=()=>{if(timer)pause();else{if(index>=frames.length-1)index=-1;el('play').textContent='Pause';tick()}};show();
</script></body></html>`;
}
