// SIM-WORLD supervisors · LOOP-AGENT-SPACE (대표 11-30 08:2x «임시 셸 스크립트가 아닌 방법으로 공식화해서 루프 에이전트 특정 멤버십을
// 볼 수 있는 기능» · LOOP-TAB-PARITY «els 목록에 루프도 상태»). Every scene drives the REAL doors on a temp universe: the real
// `eln loop owners` and `eln org show` actions (commander), the real agent.yaml reader / lint, the real agent memory home, a real
// temp msg ledger, the real view session (`eln loop view` · src/loop-agent/v3/loop-view-cli.ts) and the real `els ls` row builder
// (loopElsRows — what src/cli/els-cli.ts loopRowsForListing calls). Expectations are independent literals (rule 11) · LLM 0.
//   LOOP-VIEW-SPACE   — a `space:` declared in agent.yaml (or removed → the L0 seat's space · a loop-agent L0 climbs to OP) is the
//                       space every reader shows: `eln loop owners --json` members · `eln org show --json` loopMembers · the els
//                       rows (kind=loop · the workspace id of that space). Seeds rotate which declaration changes.
//   LOOP-VIEW-RECENT  — the view of COS (by address or id) shows its recent actions, the unread to it (count = the ledger's), what
//                       it sent (old address included) and its lessons · «살아 있음» · the els row carries the same unread.
//   LOOP-VIEW-STALL   — the tick stops (older than 3 × its 5-minute wake) → the view says «멈춤» and names the L0 · the els row is
//                       `stalled` · a fresh tick → `alive` again · level off → «꺼짐» / `off`.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerOwnersCommand } from '../../../kit/supervisor-index/cli.js';
import { registerOrgCommands } from '../../../cli/org-cli.js';
import { emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import { loadLoopViewPolicy, loopElsRows, storeMailPort } from '../../../loop-agent/v3/loop-view.js';
import { loopViewSession } from '../../../loop-agent/v3/loop-view-cli.js';
import { openMsgStore, readUnreadCount } from '../../../msg/msg-store.js';
import { DEFAULT_ORG } from '../../../org/org-map.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const CARDS = join(REPO, 'graphs', 'loop-agents');
const MIN = 60_000; // not-policy: unit conversion (1 minute in ms · the scenario clock unit)
const T0 = Date.parse('2026-11-30T08:30:00Z');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const sorted = (o: Record<string, unknown>): Array<[string, unknown]> => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
const seeds = (ctx: SimWorldScenarioContext): number[] => [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4];
const WORKSPACES = [{ id: 'w-op', name: 'OP' }, { id: 'w-grd', name: 'GRD' }, { id: 'w-hnd', name: 'HND' }, { id: 'w-tc', name: 'TC' }];

/** Run a commander door in-process, capturing stdout lines. */
async function door(register: (p: Command) => void, argv: string[]): Promise<string[]> {
  const out: string[] = []; const origLog = console.log; const prevExit = process.exitCode;
  console.log = (...a: unknown[]) => { out.push(a.join(' ')); };
  try { const p = new Command().exitOverride(); register(p); await p.parseAsync(argv, { from: 'user' }); }
  finally { console.log = origLog; process.exitCode = prevExit ?? 0; }
  return out;
}

/** Seed → one declaration change and the whole expected membership (literal). */
const SPACE_CASES: ReadonlyArray<{ change: string; edit: (root: string) => void; want: Record<string, [string, boolean]> }> = [
  // Exercise explicit space overrides and their removal independently of shipped card defaults.
  { change: 'steward-mail space removed → its L0 OP', edit: r => strip(r, 'steward-mail'),
    want: { 'steward-mail': ['OP', false], guardian: ['GRD', true], 'dsp': ['OP', true], 'release-rocket': ['OP', false] } },
  { change: 'guardian moved to HND', edit: r => setSpace(r, 'guardian', 'HND'),
    want: { 'steward-mail': ['OP', true], guardian: ['HND', true], 'dsp': ['OP', true], 'release-rocket': ['OP', false] } },
  { change: 'release-rocket declares TC', edit: r => setSpace(r, 'release-rocket', 'TC'),
    want: { 'steward-mail': ['OP', true], guardian: ['GRD', true], 'dsp': ['OP', true], 'release-rocket': ['TC', true] } },
  { change: 'dsp space removed → its L0 (board → OP)', edit: r => strip(r, 'dsp'),
    want: { 'steward-mail': ['OP', true], guardian: ['GRD', true], 'dsp': ['OP', false], 'release-rocket': ['OP', false] } },
  { change: 'dsp moved to HND', edit: r => setSpace(r, 'dsp', 'HND'),
    want: { 'steward-mail': ['OP', true], guardian: ['GRD', true], 'dsp': ['HND', true], 'release-rocket': ['OP', false] } },
];
const yamlOf = (root: string, id: string): string => join(root, 'graphs', 'loop-agents', id, 'agent.yaml');
function strip(root: string, id: string): void { writeFileSync(yamlOf(root, id), readFileSync(yamlOf(root, id), 'utf8').replace(/^space: [A-Z]+$/mu, '')); }
function setSpace(root: string, id: string, space: string): void {
  const text = readFileSync(yamlOf(root, id), 'utf8');
  writeFileSync(yamlOf(root, id), /^space: /mu.test(text) ? text.replace(/^space: [A-Z]+$/mu, `space: ${space}`) : text.replace(/^supervisor:\n/mu, `space: ${space}\nsupervisor:\n`));
}

async function space(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx)) {
    const c = SPACE_CASES[seed % SPACE_CASES.length]!;
    const root = join(ctx.universeRoot, `space-${seed}`); const state = join(root, 'state');
    for (const id of Object.keys(c.want)) cpSync(join(CARDS, id), join(root, 'graphs', 'loop-agents', id), { recursive: true });
    mkdirSync(state, { recursive: true });
    // Explicit fixture declarations keep the removal cases meaningful even when shipped cards derive their space.
    setSpace(root, 'steward-mail', 'OP');
    setSpace(root, 'dsp', 'OP');
    c.edit(root);
    const owners = JSON.parse((await door(p => registerOwnersCommand(p.command('loop')), ['loop', 'owners', '--repo', root, '--state-root', state, '--json'])).join('\n')) as { members: Array<{ id: string; space: string; declared: boolean }> };
    const org = JSON.parse((await door(p => registerOrgCommands(p, { repoRoot: () => root, cwd: () => root, home: () => root, stateRoot: () => state }), ['org', 'show', '--json'])).join('\n')) as { loopMembers: Array<{ id: string; space: string; declared: boolean }> };
    const rows = loopElsRows({ cardsRoot: join(root, 'graphs', 'loop-agents'), stateRoot: state, now: new Date(T0), policy: loadLoopViewPolicy(), org: DEFAULT_ORG, listing: { workspaces: WORKSPACES, panes: [] } });
    const got = (list: Array<{ id: string; space: string; declared: boolean }>) => Object.fromEntries(list.map(m => [m.id, [m.space, m.declared]]));
    const els = Object.fromEntries(rows.map(r => [r.agent, [r.workspace, r.spaceDeclared]]));
    const ids = Object.fromEntries(rows.map(r => [r.agent, r.workspaceId]));
    ctx.recorder.event('sup:loop-view-space', { seed, change: c.change, owners: got(owners.members), org: got(org.loopMembers), els, ids });
    for (const [name, table] of [['owners', got(owners.members)], ['org-show', got(org.loopMembers)], ['els-ls', els]] as const)
      if (JSON.stringify(sorted(table)) !== JSON.stringify(sorted(c.want))) return fail(`${name}-membership`, { seed, change: c.change, got: table, want: c.want });
    if (Object.keys(els).length !== 4) return fail('els-rows', { seed, els });
    if (rows.some(r => r.kind !== 'loop' || r.workspaceId !== WORKSPACES.find(w => w.name === c.want[r.agent]![0])!.id)) return fail('els-workspace-id', { seed, ids });
  }
  return { ok: true };
}

/** A temp universe with COS's home and a real msg ledger: `n` unread to COS · two sent by COS (one under the old address). */
function cosUniverse(ctx: SimWorldScenarioContext, seed: number, tag: string, tickAgoMin: number, n: number) {
  const state = join(ctx.universeRoot, `${tag}-${seed}`, 'state');
  const msgPath = join(state, 'msg', 'messages.db');
  mkdirSync(join(state, 'msg'), { recursive: true });
  const mem = fileAgentMemory(state, 'steward-mail', 'OP');
  const tick = (ago: number) => mem.writeState({ ...emptyAgentState(), lastTickAt: new Date(T0 - ago * MIN).toISOString(), ticks: 10 + seed });
  tick(tickAgoMin);
  for (const [kind, subject, why] of [['act', `answer:msg:${100 + seed}`, `s${seed} 정해진 답`], ['act', 'fold:OP', `s${seed} 10통 → 카드 1장`], ['act', `brief:msg:${200 + seed}`, `s${seed} 결정 1건 → OP`]] as const)
    mem.appendCase({ at: new Date(T0 - 3 * MIN).toISOString(), kind, subject, why, decidedBy: 'steward-mail', supervisedBy: 'OP' });
  mem.writeLessons([{ id: 'L-1', at: new Date(T0 - 60 * MIN).toISOString(), text: `s${seed} 같은 ✋ 두 번 답 금지`, pattern: 'twice', from: 'OP', status: 'active', hits: 1, lastUsedAt: null }]);
  const store = openMsgStore(msgPath);
  const unreadIds: number[] = []; const sentIds: number[] = [];
  for (let k = 0; k < n; k++) unreadIds.push(store.post({ from: 'OP', to: 'COS', kind: 'request', body: `s${seed} 대기열 어때? ${k}` }, { dedupe: false }).id);
  sentIds.push(store.post({ from: 'STEWARD-MAIL', to: 'OP', kind: 'info', body: `s${seed} 옛 주소 카드` }, { dedupe: false }).id);
  sentIds.push(store.post({ from: 'COS', to: 'TC', kind: 'reply', body: `s${seed} 정해진 답 · 근거 msg:${100 + seed}` }, { dedupe: false }).id);
  return { state, msgPath, mem, tick, store, unreadIds, sentIds };
}

function frameOf(u: ReturnType<typeof cosUniverse>, target: string, nowMs: number): { lines: string[]; snap: NonNullable<ReturnType<ReturnType<typeof loopViewSession>['snapshot']>> } {
  const s = loopViewSession({ target, cardsRoot: CARDS, stateRoot: u.state, policy: loadLoopViewPolicy(), mail: storeMailPort(u.store), msgPath: u.msgPath, org: DEFAULT_ORG, now: () => new Date(nowMs) });
  s.refresh();
  const snap = s.snapshot();
  if (!snap) throw new Error(`no snapshot: ${s.error()}`);
  return { lines: s.frame(160, 60), snap };
}
const cosRow = (u: ReturnType<typeof cosUniverse>, nowMs: number) => loopElsRows({ cardsRoot: CARDS, stateRoot: u.state, now: new Date(nowMs), policy: loadLoopViewPolicy(), org: DEFAULT_ORG,
  listing: { workspaces: WORKSPACES, panes: [] }, unread: a => a.reduce((n, x) => n + (readUnreadCount(x, u.msgPath) ?? 0), 0) }).find(r => r.agent === 'steward-mail')!;

async function recent(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx)) {
    const n = 2 + (seed % 3);
    const u = cosUniverse(ctx, seed, 'recent', 2, n);
    try {
      const target = seed % 2 ? 'COS' : 'steward-mail';
      const { lines, snap } = frameOf(u, target, T0);
      const row = cosRow(u, T0);
      const has = (s: string) => lines.some(l => l.includes(s));
      ctx.recorder.event('sup:loop-view-recent', { seed, target, head: lines.slice(0, 2), unread: row.unread, state: row.state, recentAtUtc: snap.recent[0]?.at });
      if (!lines[0]!.startsWith('● COS · ') || !lines[0]!.includes('(steward-mail) · 공간 OP · L0 OP')) return fail('head', { seed, head: lines[0] });
      if (!lines[1]!.startsWith('  살아 있음 · 마지막 틱 2분 전 · 주기 5분 · 15분 넘으면 멈춤')) return fail('alive', { seed, line: lines[1] });
      // LOOP-VIEW-KST: T0 - 3m = 2026-11-30T08:27:00.000Z → screen renders KST «11-30 17:27» while ledger snapshot stays UTC.
      if (snap.recent[0]?.at !== '2026-11-30T08:27:00.000Z') return fail('recent-ledger-not-utc', { seed, got: snap.recent[0]?.at });
      if (!has('11-30 17:27 act') || has('11-30 08:27')) return fail('recent-not-kst', { seed, lines: lines.filter(l => l.includes('fold:OP')) });
      for (const s of [`answer:msg:${100 + seed} — s${seed} 정해진 답`, `fold:OP — s${seed} 10통 → 카드 1장`, `brief:msg:${200 + seed} — s${seed} 결정 1건 → OP`])
        if (!has(s)) return fail('recent-actions', { seed, missing: s });
      if (!has(`내 앞 우편 · 미읽음 ${n} `)) return fail('unread-count', { seed, n, lines: lines.filter(l => l.includes('미읽음')) });
      if (!has(`#${u.unreadIds.at(-1)} `) || !has(`OP → COS [request]: s${seed} 대기열 어때? ${n - 1}`)) return fail('unread-rows', { seed });
      if (!has(`#${u.sentIds[1]} `) || !has(`→ TC [reply]: s${seed} 정해진 답`) || !has(`→ OP [info]: s${seed} 옛 주소 카드`)) return fail('sent-rows', { seed });
      if (!has(`L-1 [active] s${seed} 같은 ✋ 두 번 답 금지`)) return fail('lessons', { seed });
      if (row.unread !== n || row.state !== 'alive' || row.workspaceId !== 'w-op' || row.title !== 'COS') return fail('els-row', { seed, row });
    } finally { u.store.close(); }
  }
  return { ok: true };
}

async function stall(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of seeds(ctx)) {
    const ago = 15 + seed;   // past 3 × the 5-minute wake (agent.yaml max_wait_min 5 · loop-view.yaml stale_after_cadences 3)
    const u = cosUniverse(ctx, seed, 'stall', ago, 1);
    try {
      const stalled = frameOf(u, 'COS', T0).lines; const rowStalled = cosRow(u, T0);
      u.tick(0);
      const alive = frameOf(u, 'COS', T0).lines; const rowAlive = cosRow(u, T0);
      u.mem.setLevel('off', 'OP', `s${seed} 정비`, new Date(T0));
      const off = frameOf(u, 'COS', T0).lines; const rowOff = cosRow(u, T0);
      ctx.recorder.event('sup:loop-view-stall', { seed, ago, stalled: stalled[1], alive: alive[1], off: off[1], rows: [rowStalled.state, rowAlive.state, rowOff.state] });
      if (stalled[1] !== `  멈춤 · 마지막 틱 ${ago}분 전 · 주기 5분 · 15분 넘으면 멈춤 · 틱 ${10 + seed} · → L0 OP 확인` || !stalled[0]!.startsWith('✕ COS')) return fail('stalled-view', { seed, head: stalled.slice(0, 2) });
      if (rowStalled.state !== 'stalled' || rowStalled.lastTickAgeMin !== ago) return fail('stalled-row', { seed, row: rowStalled });
      if (!alive[1]!.startsWith('  살아 있음 · 마지막 틱 0분 전') || rowAlive.state !== 'alive') return fail('recovered', { seed, line: alive[1], row: rowAlive.state });
      if (!off[1]!.startsWith('  꺼짐 · ') || !off[0]!.endsWith('level off') || rowOff.state !== 'off') return fail('off', { seed, head: off.slice(0, 2), row: rowOff.state });
    } finally { u.store.close(); }
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LOOP-VIEW-SPACE', title: 'agent.yaml space: (or the L0 seat\'s space when absent) is what `eln loop owners` · `eln org show` · `els ls` (kind=loop · the space\'s workspace id) all show', run: space },
  { id: 'LOOP-VIEW-RECENT', title: '`eln loop view COS|steward-mail`: recent actions · unread to it (the ledger\'s count) · sent by it (old address too) · lessons · «살아 있음» · the els row carries the unread', run: recent },
  { id: 'LOOP-VIEW-STALL', title: 'tick older than 3 × its wake → «멈춤» naming the L0 · els row stalled · a fresh tick → alive · level off → «꺼짐» / off', run: stall },
];
