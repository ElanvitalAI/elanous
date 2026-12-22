// SIM-WORLD supervisors · ORG-CHANGE-ALWAYS-TO-OP (대표 11-30 11:0x «주요 보직 변경 등은 OP 가 무조건 알게» · «배치도 그렇고요 els» ·
// D-20261129-04 감독 구조 변경 = 시뮬 필수). Every scene drives the REAL shipped graph body (graphs/triggers/org-change-notify.yaml
// through readGraphBody ⊕ GRAPH_BODY_TICK), the real shared kind (org-change-kind ⊕ kit/org-change ⊕ graphs/policies/org-change.yaml),
// the real runtime closed loop (kit/incident readbacks on a temp state root) and the real COS door verdict — only the doors (git
// commits · canon · ledgers · journal · mail · bus · seen · memory) are ports. Expectations are independent literals (rule 11).
//   SUP-ORG-CHANGE-LAND   — a PR that changes seat-roles (a seat's scope) ⊕ an agent.yaml space ⊕ an address lands → ONE OP card
//                           (kind urgent → router wake-now p0 → the COS door passes it to OP at once) ⊕ ONE HQ bus decision ⊕ the
//                           pinned memory card org-current rewritten (the hand card org-current-1130 deleted once) · a README-only
//                           landing in the same tick adds nothing · a quiet tick sends nothing.
//   SUP-ORG-CHANGE-UNSEEN — OP never sees the card → 30 min → ONE re-notify → 30 min → ONE incident owned by AUD · when OP sees the
//                           re-notify (even seeds) the readback is met and no incident opens.
//   SUP-ORG-CHANGE-LAYOUT — OP moves five seat tabs to the TC space inside two minutes → ONE 배치 card (actor OP · 5 lines) once OP
//                           is quiet 3 min (none while moving) · a hand tab restarted in place and a new pool hand → OP 0 (DSP ledger).
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createOrgChangeBody, readOrgState, type OrgChangeDeps } from '../../../loop-agent/v3/org-change-kind.js';
import { loopViewPaneAgent } from '../../../loop-agent/v3/loop-view.js';
import { loadOrgChangePack, type JournalLike, type LayoutAuditRow, type RepoCommit } from '../../../kit/org-change/index.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { readStewardMailPolicy, stewardRoute } from '../../../kit/mail-route/steward-mail.js';
import { cosDoorVerdict, readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: unit conversion (the scenario clock unit)
const T0 = Date.parse('2026-11-30T02:00:00Z');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** A ledger's size read fresh (the world arrays grow across awaits — never a narrowed literal). */
const size = (xs: readonly unknown[]): number => xs.length;

interface Mail { readonly id: number; readonly key: string; readonly to: string; readonly kind: string; readonly body: string; readonly m: number }
interface World {
  commits: RepoCommit[]; head: string;
  canon: Array<{ path: string; doc: unknown }>;
  ops: Record<string, unknown>;
  journal: JournalLike; audit: LayoutAuditRow[];
  mails: Mail[]; bus: string[]; memory: string[]; seen: Set<number>; notices: IncidentNotice[];
}

function universe(ctx: SimWorldScenarioContext, part: string) {
  const stateRoot = join(ctx.universeRoot, `${part}-${ctx.engine}-${ctx.seed}`); mkdirSync(stateRoot, { recursive: true });
  const { policy, error } = loadIncidentPolicy(); if (!policy) throw new Error(error ?? 'incident policy');
  const { pack, error: pErr } = loadOrgChangePack(); if (!pack) throw new Error(pErr ?? 'org-change pack');
  const gb = readGraphBody('org-change-notify');
  let minute = 0;
  const w: World = { commits: [], head: 'h0'.padEnd(40, '0'), canon: [], ops: { 'seat-registry': { seats: [] } }, journal: { workspaces: [], tabs: [], panes: [] }, audit: [], mails: [], bus: [], memory: [], seen: new Set(), notices: [] };
  const deps: OrgChangeDeps = {
    pack: () => pack,
    commits: (_p, cursor, max) => {
      if (cursor === null) return { head: w.head, commits: [] };
      const i = w.commits.findIndex(c => c.sha === cursor);
      return { head: w.head, commits: (i < 0 ? w.commits : w.commits.slice(i + 1)).slice(0, max) };
    },
    canon: () => ({ ref: w.head, files: w.canon }),
    ops: () => w.ops,
    journal: () => w.journal,
    layoutAudit: since => w.audit.filter(r => Date.parse(r.at) >= since),
    isHand: seat => seat.startsWith('HAND-'),
    loopAgentOf: loopViewPaneAgent,
    landed: () => true,
    post: (key, to, body, kind) => { if (w.mails.some(m => m.key === key)) return null; const id = size(w.mails) + 1; w.mails.push({ id, key, to, kind, body, m: minute }); return id; },
    bus: (_p, key) => { w.bus.push(key); return `b${size(w.bus)}`; },
    seen: ids => ids.some(i => w.seen.has(i)),
    remember: (_p, card) => { w.memory.push(card.description); return { ok: true, line: 'OP 고정 기억 카드 갱신 · 손 카드 org-current-1130 지움' }; },
  };
  const body = createOrgChangeBody({ stateRoot, card: gb.card }, deps);
  const memory = fileAgentMemory(stateRoot, gb.card.id, gb.card.supervisor);
  memory.setLevel('live', gb.card.supervisor, 'sim: live');
  const io: IncidentIo = { stateRoot, policy, notify: n => { w.notices.push(n); } };
  const ports: AgentPorts = { memory, post: () => null, beat: () => undefined, llm: null, incidents: io };
  const tick = (m: number): Promise<TickReport> => { minute = m; return tickAgent(gb.card, body, ports, new Date(T0 + m * MIN), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) }); };
  return { stateRoot, w, tick, gb, pack, io };
}

/** The canon at a ref: seat-roles ⊕ org-map ⊕ one agent.yaml ⊕ the address book. */
function canon(scope: string, space: string, addr: Record<string, unknown>) {
  return [
    { path: 'graphs/policies/seat-roles.yaml', doc: { seats: { OP: { kind: 'coordinator', pool: false }, BRD: { kind: 'hand', pool: false, scope } } } },
    { path: 'src/org/org-map.ts', doc: { seats: { OP: { role: 'coo' }, BRD: { role: 'leader' } }, spaces: { hq: { leader: 'OP' } }, duties: { board: 'OP' } } },
    { path: 'graphs/loop-agents/guardian/agent.yaml', doc: { identity: { address: 'GUARDIAN' }, space } },
    { path: 'src/kit/mail-door/addresses.yaml', doc: { addresses: addr } },
  ];
}
const commit = (sha: string, m: number, subject: string, files: RepoCommit['files']): RepoCommit => ({ sha: sha.padEnd(40, sha.slice(-1)), at: new Date(T0 + m * MIN).toISOString(), subject, files });

// ── SUP-ORG-CHANGE-LAND ───────────────────────────────────────────────────────────────────────────────────────────────
async function land(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'land'); const w = u.w;
  w.canon = canon('OP', 'OP', {});
  await u.tick(0); // baseline: cursor at the head · ops / layout baselines · the memory card from the canon
  if (size(w.mails) !== 0 || size(w.memory) !== 1) return fail('baseline', { mails: size(w.mails), memory: size(w.memory) });
  // seeds vary how many canon files the one PR touched (1..3) — it is still ONE card
  const n = 1 + (ctx.seed % 3);
  const files: RepoCommit['files'] = [
    { path: 'graphs/policies/seat-roles.yaml', before: { seats: { BRD: { kind: 'hand', pool: false, scope: 'OP' } } }, after: { seats: { BRD: { kind: 'hand', pool: false, scope: 'TC' } } } },
    { path: 'graphs/loop-agents/guardian/agent.yaml', before: { space: 'OP' }, after: { space: 'SUP' } },
    { path: 'src/kit/mail-door/addresses.yaml', before: { addresses: {} }, after: { addresses: { DOC: { forward: 'RUN-DOCTOR' } } } },
  ].slice(0, n);
  const c1 = commit(`c1${ctx.seed}`, 4, `feat(org): space reorg seed ${ctx.seed} (#4100${ctx.seed})`, files);
  const c2 = commit(`c2${ctx.seed}`, 4, 'docs: readme (#41100)', [{ path: 'README.md', before: 'a', after: 'b' }]);
  w.commits = [c1, c2]; w.head = c2.sha;
  w.canon = canon(n >= 1 ? 'TC' : 'OP', n >= 2 ? 'SUP' : 'OP', n >= 3 ? { DOC: { forward: 'RUN-DOCTOR' } } : {});
  await u.tick(5);
  const cards = w.mails.filter(m => m.key.startsWith('org-change:'));
  if (!same(cards.map(c => `${c.to}:${c.kind}:${c.key}`), [`OP:urgent:org-change:pr:4100${ctx.seed}`])) return fail('one-card', cards.map(c => c.key));
  const first = cards[0]!.body.split('\n')[0];
  const who = ['BRD', 'guardian', 'DOC'].slice(0, n).join(' · ');
  if (first !== `[보직 변경 · AUD] ${who} — ${n}건`) return fail('card-title', first);
  if (!cards[0]!.body.includes(`근거: PR #4100${ctx.seed}`)) return fail('card-evidence', cards[0]!.body);
  if (!same(w.bus, [`org-change:pr:4100${ctx.seed}`])) return fail('one-bus', w.bus);
  if (size(w.memory) !== 2) return fail('memory-regenerated', w.memory);
  // the real door: AUD's urgent card → router wake-now p0 → the COS door delivers it as ① urgent (to OP in tab mode, or to steward in organ mode)
  const route = stewardRoute({ id: 1, from: 'AUD', to: 'OP', body: cards[0]!.body, kind: cards[0]!.kind, intent: 'info', refs: [cards[0]!.key] }, readStewardMailPolicy());
  const door = readCosDoorPolicy();
  if (!route || route.verdict !== 'wake-now' || route.reason !== 'p0') return fail('router', route);
  const doorVerdict = door ? cosDoorVerdict(door, { from: 'AUD', to: 'OP', refs: [cards[0]!.key] }, { verdict: route.verdict, reason: route.reason }, 0) : null;
  const urgentOk = door?.seatReader === 'organ'
    ? doorVerdict?.action === 'steward' && doorVerdict.to === door.steward && doorVerdict.tier === 'urgent'
    : doorVerdict?.action === 'pass';
  if (!urgentOk) return fail('cos-door', doorVerdict ?? 'no door policy');
  // a quiet tick: nothing new
  w.seen.add(cards[0]!.id);
  await u.tick(10);
  if (size(w.mails) !== 1 || size(w.bus) !== 1 || size(w.memory) !== 2) return fail('quiet', { mails: size(w.mails), bus: size(w.bus), memory: size(w.memory) });
  if (readOrgState(u.stateRoot, u.gb.card.id).cursor !== c2.sha) return fail('cursor', readOrgState(u.stateRoot, u.gb.card.id).cursor);
  ctx.recorder.event('sup:org-change-land', { seed: ctx.seed, files: n, card: cards[0]!.key });
  return { ok: true };
}

// ── SUP-ORG-CHANGE-UNSEEN ─────────────────────────────────────────────────────────────────────────────────────────────
async function unseen(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'unseen'); const w = u.w;
  w.canon = canon('OP', 'OP', {});
  await u.tick(0);
  w.commits = [commit(`u1${ctx.seed}`, 1, `chore(org): AUD = SUP 대표 (#4120${ctx.seed})`, [{ path: 'src/org/org-map.ts', before: { seats: {} }, after: { seats: { AUD: { role: 'steward' } } } }])];
  w.head = w.commits[0]!.sha;
  await u.tick(2);
  const card = w.mails.find(m => m.key === `org-change:pr:4120${ctx.seed}`);
  if (!card) return fail('card', w.mails.map(m => m.key));
  const r1 = await u.tick(20); // inside the 30-min window: no re-notify
  if (size(w.mails) !== 1) return fail('early-renotify', w.mails.map(m => `${m.m}:${m.key}`));
  void r1;
  await u.tick(33); // past 30 min unseen → ONE re-notify (the closed loop's retry runs org-card again)
  const re = w.mails.filter(m => m.key.endsWith('#renotify'));
  if (!same(re.map(m => `${m.m}:${m.to}:${m.kind}`), ['33:OP:urgent'])) return fail('renotify', w.mails.map(m => `${m.m}:${m.key}`));
  if (!re[0]!.body.startsWith('[재알림 · 30분 안 봄] [보직 변경 · AUD] AUD — 1건')) return fail('renotify-body', re[0]!.body);
  const seesIt = ctx.seed % 2 === 0;
  if (seesIt) w.seen.add(re[0]!.id);
  await u.tick(40);
  await u.tick(65); // past the retry's deadline
  await u.tick(70);
  const inc = readIncidents(u.io).filter(i => i.key.startsWith('readback:org-card-seen:'));
  if (seesIt) { if (inc.length !== 0) return fail('seen-no-incident', inc.map(i => i.key)); }
  else {
    if (!same(inc.map(i => i.owner), ['AUD'])) return fail('incident-aud', inc.map(i => `${i.key}→${i.owner}`));
    if (w.mails.filter(m => m.key.endsWith('#renotify')).length !== 1) return fail('one-renotify-only', w.mails.map(m => m.key));
  }
  ctx.recorder.event('sup:org-change-unseen', { seed: ctx.seed, seen: seesIt, incidents: inc.length });
  return { ok: true };
}

// ── SUP-ORG-CHANGE-LAYOUT ─────────────────────────────────────────────────────────────────────────────────────────────
async function layout(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const u = universe(ctx, 'layout'); const w = u.w;
  w.canon = canon('OP', 'OP', {});
  const seats = ['TC', 'UX', 'MK', 'BRD', 'ADMIN'];
  const hands = ['HAND-01', 'HAND-02', 'HAND-03'];
  const ws = [{ id: 'w-op', name: 'OP' }, { id: 'w-tc', name: 'TC' }, { id: 'w-hnd', name: 'HND' }];
  const j = (where: Record<string, string>, tabSuffix: Record<string, string> = {}): JournalLike => ({
    workspaces: ws, tabs: Object.entries(where).map(([s, x]) => ({ id: `t-${s}${tabSuffix[s] ?? ''}`, workspaceId: x })),
    panes: Object.keys(where).map(s => ({ id: `p-${s}${tabSuffix[s] ?? ''}`, tabId: `t-${s}${tabSuffix[s] ?? ''}`, seatIdentity: s })),
  });
  w.journal = j({ ...Object.fromEntries(seats.map(s => [s, 'w-op'])), ...Object.fromEntries(hands.map(h => [h, 'w-hnd'])) });
  await u.tick(0);
  // OP moves the five seat tabs to TC within two minutes (seed shifts the spacing) · DSP restarts HAND-02 in place (a new tab id,
  // same space) · the pool grows by one hand (HAND-0<4+seed>)
  const gap = 10 + ctx.seed * 4; // seconds between moves: 14..30 → the last move at ≤ 2 min
  w.audit = seats.map((s, i) => ({ at: new Date(T0 + 30_000 + i * gap * 1000).toISOString(), op: 'move-tab', actor: 'OP', tab: `t-${s}`, ws: 'TC' }));
  const grown = `HAND-${String(4 + ctx.seed).padStart(2, '0')}`;
  w.audit.push({ at: new Date(T0 + 60_000).toISOString(), op: 'new', actor: 'DSP', ws: 'HND', seat: 'HAND-02' }, { at: new Date(T0 + 70_000).toISOString(), op: 'new', actor: 'GUARDIAN', ws: 'HND', seat: grown });
  w.journal = j({ ...Object.fromEntries(seats.map(s => [s, 'w-tc'])), ...Object.fromEntries([...hands, grown].map(h => [h, 'w-hnd'])) }, { 'HAND-02': '-r1' });
  await u.tick(3); // last move at ≤ 2:30 → OP not quiet for 3 min yet → no card
  if (size(w.mails) !== 0) return fail('card-while-moving', w.mails.map(m => m.key));
  await u.tick(6);
  const cards = w.mails.filter(m => m.key.startsWith('org-change:layout:'));
  if (cards.length !== 1 || size(w.mails) !== 1) return fail('one-layout-card', w.mails.map(m => m.key));
  const lines = cards[0]!.body.split('\n');
  if (lines[0] !== '[배치 변경 · AUD] ADMIN · BRD · MK · TC · UX — 5건') return fail('layout-title', lines[0]);
  if (!same(lines.slice(1, 6), ['· ADMIN 탭 이동 OP → TC', '· BRD 탭 이동 OP → TC', '· MK 탭 이동 OP → TC', '· TC 탭 이동 OP → TC', '· UX 탭 이동 OP → TC'])) return fail('layout-lines', lines);
  if (!cards[0]!.body.includes('명령 주체 OP')) return fail('layout-actor', cards[0]!.body);
  const dsp = readFileSync(join(u.stateRoot, u.pack.layout.dspLedger), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { who: string; what: string; actor: string });
  if (!same(dsp.map(d => `${d.what}:${d.who}:${d.actor}`), [`tab-open:${grown}:GUARDIAN`])) return fail('dsp-ledger', dsp);
  await u.tick(12);
  if (size(w.mails) !== 1) return fail('quiet-after', w.mails.map(m => m.key));
  ctx.recorder.event('sup:org-change-layout', { seed: ctx.seed, card: cards[0]!.key, dsp: dsp.length });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'SUP-ORG-CHANGE-LAND', title: 'seat-roles · agent.yaml space · address PR lands → ONE OP card (COS ①) ⊕ ONE bus decision ⊕ org-current rewritten · README landing 0 · quiet tick 0', run: land },
  { id: 'SUP-ORG-CHANGE-UNSEEN', title: 'OP card unseen 30 min → ONE re-notify → unseen 30 more → ONE incident owned by AUD · seen after re-notify → no incident', run: unseen },
  { id: 'SUP-ORG-CHANGE-LAYOUT', title: 'five seat tabs moved by OP inside 2 min → ONE 배치 card after 3 quiet min · hand restart in place ⊕ pool growth → OP 0 (DSP ledger)', run: layout },
];
