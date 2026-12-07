// `eln loop dump` — LOOP-DUMP (대표 12-01 17:0x «조율자·루프 에이전트 활동 덤프 · 탭 수준의 디버깅 정보»). Read-only: the agent homes,
// the trigger registry (opened read-only), the rights exec ledger, the msg store (read-only handle), incidents and one `elanous logs`
// query. Writes only ~/.elanous/loop-dumps/<at>/ (index.md · index.json · <id>.md · <id>.json · seat-<ADDR>.md). The judgement and
// rendering are loop-dump.ts (pure); this file gathers the facts (each source fail-open into «모름») and runs remote hosts in parallel.
import type { Command } from 'commander';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { cardsRoot } from '../card.js';
import { agentHome } from '../memory.js';
import { collectResolvedLoopView, loadLoopViewPolicy, storeMailPort, type LoopViewPolicy } from './loop-view.js';
import { lintAgentDir } from './agent-yaml.js';
import { scaleLine } from './scale-status-line.js';
import { loadCursor, readJsonlSince, saveCursor, type CursorFile, type ReadStats } from './jsonl-cursor.js';
import {
  buildAgentDump, buildSeatDump, childRunFactFromJob, dumpFileStem, indexRows, journalFilesFor, lastTickOf, loadLoopDumpPolicy, maskText, parseSinceMin, readJsonFile,
  maskDeep, renderAgentMd, renderIndexMd, renderSeatMd,
  type AgentDump, type AgentFacts, type CaseRow, type ExecRow, type FireFact, type IncidentFact, type JournalRow, type LogRow, type LoopDumpPolicy, type MailFact,
  type SeatDump, type SpeakRow, type TriggerFact, REGISTRY_SOURCE,
} from './loop-dump.js';
import type { MsgStore } from '../../msg/msg-store.js';
import { findAgent, readAgents, loopMembership, type AgentDecl } from '../../kit/supervisor-index/owners.js';
import { deskRoot } from '../../kit/gate-desk/paths.js';
import type { Job } from '../../kit/gate-desk/index.js';

export interface DumpRun {
  readonly at: string; readonly dir: string | null; readonly sinceMin: number; readonly hosts: readonly string[]; readonly hostErrors: readonly string[]; readonly loops: readonly AgentDump[]; readonly seats: readonly SeatDump[];
  /** COORD-PROBE-30M: ledger bytes read this run (incremental cursor) · full / incremental file reads · wall ms */
  readonly read: { readonly bytes: number; readonly full: number; readonly incremental: number; readonly ms: number };
}

/** The instance state root — the resolver alone (src/loop-agent/live.ts pulls the LLM ports; the dump never needs them). */
const instanceRoot = (): string => (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();

const localHost = (): string => hostname().split('.')[0] || 'local';
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 160);

/** Mail facts for addresses over a read-only store: the ledger's own unread count ⊕ the oldest unacked ⊕ newest rows ⊕ sent. */
function mailFacts(store: MsgStore | null, addresses: readonly string[], rows: number, owedBy?: (store: MsgStore, address: string) => Array<{ id: number; createdAt: string; from: string; kind?: string | null; body: string }>): MailFact | null {
  if (!store) return null;
  if (owedBy) {
    // a loop agent: what its own-inbox door owes (pendingOwnMail · the door's own window) — the ledger count is shown beside it
    try {
      const owed = addresses.flatMap(a => owedBy(store, a)).sort((x, y) => y.id - x.id);
      const port = storeMailPort(store); const sent = port.sent(addresses, rows); const ledger = port.unread(addresses, 0);
      const oldest = owed.reduce<string | null>((o, m) => (!o || Date.parse(m.createdAt) < Date.parse(o) ? m.createdAt : o), null);
      return { unread: owed.length, oldestUnreadAt: oldest, unreadRows: owed.slice(0, rows).map(m => ({ id: m.id, at: m.createdAt, peer: m.from, kind: m.kind ?? null, body: m.body })),
        sent: sent ?? [], ledgerUnread: ledger ? ledger.count : null };
    } catch { return null; }
  }
  const port = storeMailPort(store);
  const unread = port.unread(addresses, rows); const sent = port.sent(addresses, rows);
  if (!unread || !sent) return null;
  let oldest: string | null = null;
  try {
    for (const a of addresses) { const first = store.list(a, store.getCursor(a), 1)[0]; if (first && (!oldest || Date.parse(first.createdAt) < Date.parse(oldest))) oldest = first.createdAt; }
  } catch { oldest = null; }
  return { unread: unread.count, oldestUnreadAt: unread.count > 0 ? oldest : null, unreadRows: unread.rows, sent };
}

const normSup = (s: unknown): string => (typeof s === 'string' ? s.trim().toLowerCase().replace(/^loop:/u, '').replace(/@.*$/u, '') : '');

/** Read-only scan of `<stateRoot>/gate-desk/jobs/*.json`: absent → [], corrupt/unreadable → null (never creates dirs/locks). */
export function readDeskJobsReadOnly(stateRoot: string, deskRootFn: (s: string) => string): readonly Job[] | null {
  try {
    const root = deskRootFn(stateRoot);
    if (!existsSync(root)) return [];
    if (!statSync(root).isDirectory()) return null;
    const jobsDir = join(root, 'jobs');
    if (!existsSync(jobsDir)) return [];
    if (!statSync(jobsDir).isDirectory()) return null;
    const out: Job[] = [];
    for (const f of readdirSync(jobsDir)) {
      if (!f.endsWith('.json')) continue;
      const raw = JSON.parse(readFileSync(join(jobsDir, f), 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object') return null;
      const j = raw as Record<string, unknown>;
      if (typeof j.key !== 'string' || typeof j.kind !== 'string' || typeof j.by !== 'string' || typeof j.status !== 'string'
        || typeof j.queuedAt !== 'string' || typeof j.updatedAt !== 'string' || typeof j.attempt !== 'number'
        || !j.params || typeof j.params !== 'object') return null;
      out.push(raw as Job);
    }
    return out.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.key.localeCompare(b.key));
  } catch { return null; }
}

interface TrigRow { graphId: string; stage: string; lastStatus: string | null; lastAt: string | null; lastWindow: string | null; cron?: string; condition?: { cooldownMin?: number }; supervisor?: string; ops?: { owner: string } }
interface Shared {
  readonly stateRoot: string; readonly cards: string; readonly definitions: DumpDefinitions; readonly now: Date; readonly fromMs: number; readonly policy: LoopDumpPolicy;
  readonly triggers: { rows: TrigRow[]; fires: (g: string) => FireFact[] } | null;
  readonly exec: ExecRow[] | null; readonly incidents: IncidentFact[] | null; readonly store: MsgStore | null; readonly logs: Map<string, LogRow[]> | null;
  readonly deskJobs: readonly Job[] | null;
  readonly org: import('../../org/org-map.js').OrgMap; readonly host: string;
  readonly owed: ((store: MsgStore, address: string) => Array<{ id: number; createdAt: string; from: string; kind?: string | null; body: string }>) | null;
  /** COORD-PROBE-30M: per-agent cursor dir (incremental tails) · the run's read counters */
  /** null = a no-write run (`--no-write` · write:false): cursors are read but never saved */
  readonly cursorDir: string; readonly saveCursors: boolean; readonly stats: ReadStats;
}
/** Rows kept per ledger in a cursor (the window's rows · well above what any page shows). */
// no row cap (review 3): the cursor keeps every in-window row the old tail read kept — the observation scope is unchanged
const CURSOR_ROWS = Number.POSITIVE_INFINITY;

function agentFacts(sh: Shared, decl: AgentDecl): AgentFacts {
  const unreadable: string[] = [];
  const cursorPath = join(sh.cursorDir, `${decl.id}.json`); const cur: CursorFile = loadCursor(cursorPath);
  const home = agentHome(sh.stateRoot, decl.id);
  const lint = sh.definitions.lint(decl.id);
  const [member] = loopMembership([decl], sh.org);
  const view = collectResolvedLoopView({
    cardsRoot: sh.cards, stateRoot: sh.stateRoot, now: sh.now, policy: sh.definitions.viewPolicy(), light: true,
  }, decl, member!, lint);
  const compiled = lint.ok ? lint.compiled : null;
  const rightsProfile = lint.rightsProfile ?? null;
  const tail = <T>(name: string, p: string): T[] | null => { try { return readJsonlSince<T>(p, cur, sh.fromMs, sh.policy.tailBytes, sh.stats, CURSOR_ROWS); } catch (e) { unreadable.push(`${name}: ${errMsg(e)}`); return null; } };
  let journal: JournalRow[] | null = [];
  try { for (const f of journalFilesFor(join(home, 'journal'), sh.fromMs, sh.now.getTime())) journal.push(...readJsonlSince<JournalRow>(f, cur, sh.fromMs, sh.policy.tailBytes, sh.stats, CURSOR_ROWS)); } catch (e) { unreadable.push(`journal: ${errMsg(e)}`); journal = null; }
  const state = readJsonFile(join(home, 'state.json'));
  const addresses = [...new Set([decl.address, ...(decl.voices ?? [])])].map(a => a.toUpperCase());
  const mine = (t: TrigRow): boolean =>
    t.graphId === decl.trigger || normSup(t.supervisor) === decl.id.toLowerCase() || (!!t.ops?.owner && addresses.includes(t.ops.owner.toUpperCase()));
  // the agent's own wake trigger first (the stalled line names it) · then the graphs it supervises
  const trigRows = sh.triggers ? sh.triggers.rows.filter(mine).sort((a, b) => Number(b.graphId === decl.trigger) - Number(a.graphId === decl.trigger)) : [];
  if (!sh.triggers) unreadable.push(REGISTRY_SOURCE);
  const triggers: TriggerFact[] = trigRows.map(t => ({ graphId: t.graphId, stage: t.stage, lastStatus: t.lastStatus, lastAt: t.lastAt, lastWindow: t.lastWindow,
    schedule: t.cron ? `cron ${t.cron}` : t.condition ? `condition (cooldown ${t.condition.cooldownMin ?? 0}m)` : '—' }));
  const fires = sh.triggers ? trigRows.flatMap(t => sh.triggers!.fires(t.graphId)) : [];
  const hist = Array.isArray(state?.kpiHistory) ? (state!.kpiHistory as Array<{ at?: unknown; v?: unknown }>).map(h => ({ at: String(h.at ?? ''), v: typeof h.v === 'number' ? h.v : null })) : null;
  const voiceTurns = Array.isArray(state?.voiceTurns) ? (state!.voiceTurns as unknown[]).filter((t): t is number => typeof t === 'number') : null;
  const mail = mailFacts(sh.store, addresses, sh.policy.mailRows, sh.owed ?? undefined);
  if (!mail) unreadable.push('우편 원장');
  const deskIds = new Set([...addresses, decl.id.toUpperCase()]);
  const childRuns = sh.deskJobs ? sh.deskJobs.filter(j => deskIds.has(j.by.toUpperCase())).map(childRunFactFromJob) : null;
  if (sh.deskJobs === null) unreadable.push('게이트 접수처 원장');
  const cases = tail<CaseRow>('cases', join(home, 'cases.jsonl')); const speak = tail<SpeakRow>('speak', join(home, 'speak.jsonl'));
  if (sh.saveCursors) saveCursor(cursorPath, cur);
  return {
    id: decl.id, address: decl.address, name: view.name, host: sh.host, space: view.space, l0: view.l0, rank: compiled?.rank ?? null,
    level: view.level, levelBy: view.levelBy, liveness: view.liveness, lastTickAt: view.lastTickAt, cadenceMin: view.cadenceMin, staleAfterMin: view.staleAfterMin,
    refused: view.refused,
    llm: { voiceModel: compiled?.voice.model ?? null, turnsPerHour: compiled?.budget.llmTurnsPerHour ?? null, voicePerHourMax: compiled?.voice.perHourMax ?? null },
    judgeTurnsMs: (() => { const j = readJsonFile(join(home, 'v3', 'state.json')); return Array.isArray(j?.llmTurns) ? (j!.llmTurns as unknown[]).filter((t): t is number => typeof t === 'number') : null; })(),
    rightsProfile, kpis: view.kpis, kpiHistory: hist, triggers, fires,
    journal, cases,
    exec: sh.exec ? sh.exec.filter(e => addresses.includes(String(e.agent).toUpperCase()) || String(e.agent).toLowerCase() === decl.id) : null,
    lastTick: lastTickOf(readJsonFile(join(home, 'last-tick.json'))),
    childRuns,
    scale: (() => { const j = readJsonFile(join(home, 'last-scale.json')); return j ? scaleLine(j as unknown as Parameters<typeof scaleLine>[0]) : null; })(),
    voiceTurnsMs: voiceTurns, speak,
    mail, incidents: sh.incidents ? sh.incidents.filter(i => addresses.includes(i.owner.toUpperCase()) || addresses.includes(i.holder.toUpperCase())) : null,
    logs: sh.logs ? sh.logs.get(decl.id) ?? [] : null,
    unreadable: [...unreadable, ...(sh.exec ? [] : ['행동 실행 원장']), ...(sh.incidents ? [] : ['사건 원장'])],
  };
}

/** One `elanous logs` query (warn↑ · the window) for every agent — rows grouped by the agent id they name. Fail-open (null). */
async function logsByAgent(ids: readonly string[], sinceMin: number, policy: LoopDumpPolicy, stateDir: string): Promise<Map<string, LogRow[]> | null> {
  if (!ids.length) return new Map();
  const grep = ids.flatMap(id => [`loop-agent:${id}`, `loop:${id}`]).slice(0, 32).join('|');
  const args = ['logs', '--level', 'warn', '--since', `${Math.ceil(sinceMin)}m`, '--grep', grep, '--json', '--limit', '500'];
  try {
    // the one child-elanous door (universe stamp = this dump's state root)
    const { spawnElanousBun } = await import('../../instance/spawn-elanous.js');
    const p = spawnElanousBun(args, { stateDir, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    try { p.stdin.end(); } catch { /* closed */ }
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, policy.logsTimeoutSec * 1000);
    const text = await new Response(p.stdout).text(); clearTimeout(timer); await p.exited;
    const out = new Map<string, LogRow[]>();
    for (const line of text.split('\n')) {
      if (!line.startsWith('{') || line.includes('"_meta"')) continue;
      let r: { ts?: string; level?: string; category?: string; event?: string; data?: string };
      try { r = JSON.parse(line) as typeof r; } catch { continue; }
      const blob = `${r.category ?? ''} ${r.event ?? ''} ${r.data ?? ''}`;
      for (const id of ids) if (blob.includes(`loop-agent:${id}`) || blob.includes(`loop:${id}`)) {
        const rows = out.get(id) ?? []; rows.push({ at: r.ts ?? '', level: r.level ?? '?', category: r.category ?? '?', event: r.event ?? '?', text: (r.data ?? '').slice(0, 400) }); out.set(id, rows);
      }
    }
    return out;
  } catch { return null; }
}

/** Remote hosts: `ssh <host> eln loop dump --json --no-write` in parallel, bounded · a failure is one «✕ host: why» line. */
async function remoteDumps(hosts: readonly string[], since: string, policy: LoopDumpPolicy): Promise<{ loops: AgentDump[]; seats: SeatDump[]; errors: string[] }> {
  const loops: AgentDump[] = []; const seats: SeatDump[] = []; const errors: string[] = [];
  await Promise.all(hosts.map(async h => {
    try {
      // the remote host's installed CLI (policy remote_command) — not a local child universe
      const remote = [...policy.remoteCommand, '--json', '--no-write', '--no-logs', '--since', since];
      const p = Bun.spawn(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', h, ...remote],
        { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
      const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, policy.remoteTimeoutSec * 1000);
      const [text, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]); clearTimeout(timer);
      const rc = await p.exited;
      if (rc !== 0) { errors.push(`${h}: rc=${rc} ${err.split('\n').find(Boolean)?.slice(0, 160) ?? ''}`); return; }
      const j = JSON.parse(text) as { loops?: AgentDump[]; seats?: SeatDump[] };
      loops.push(...(j.loops ?? [])); seats.push(...(j.seats ?? []));
    } catch (e) { errors.push(`${h}: ${errMsg(e)}`); }
  }));
  return { loops, seats, errors };
}

export interface DumpOptions {
  agent?: string; since?: string; json?: boolean; out?: string; hosts?: string; write?: boolean; logs?: boolean; seats?: boolean; stateRoot?: string;
  /** API only (the probe · scenes): the msg store path (default the instance's) · the agent ids to dump (default every agent.yaml) */
  msgPath?: string; only?: readonly string[];
}

interface DumpDefinitions {
  cards: string;
  agents(): readonly AgentDecl[];
  lint(id: string): ReturnType<typeof lintAgentDir>;
  policy(): LoopDumpPolicy;
  viewPolicy(): LoopViewPolicy;
}

/** The overview and drills in one probe cycle share a snapshot of the definitions. */
export function createLoopDumpCollector(): (options: DumpOptions) => Promise<DumpRun> {
  const cards = cardsRoot();
  const parsedYaml = new Map<string, unknown>();
  const parseYaml = (text: string): unknown => {
    if (!parsedYaml.has(text)) parsedYaml.set(text, parse(text));
    return parsedYaml.get(text);
  };
  const lints = new Map<string, ReturnType<typeof lintAgentDir>>();
  let agents: AgentDecl[] | undefined;
  let policy: LoopDumpPolicy | undefined;
  let viewPolicy: LoopViewPolicy | undefined;
  const definitions: DumpDefinitions = {
    cards,
    agents: () => agents ??= readAgents(resolve(cards, '..', '..'), parseYaml),
    lint(id) {
      const cached = lints.get(id);
      if (cached) return cached;
      const lint = lintAgentDir(join(cards, id), { triggersDir: join(cards, '..', 'triggers'), parseYaml });
      lints.set(id, lint);
      return lint;
    },
    policy: () => policy ??= loadLoopDumpPolicy(),
    viewPolicy: () => viewPolicy ??= loadLoopViewPolicy(),
  };
  return options => collectLoopDump(options, definitions);
}

export function runLoopDump(options: DumpOptions): Promise<DumpRun> {
  return createLoopDumpCollector()(options);
}

async function collectLoopDump(o: DumpOptions, definitions: DumpDefinitions): Promise<DumpRun> {
  const policy = definitions.policy();
  const now = new Date();
  const sinceMin = parseSinceMin(o.since, now) ?? policy.sinceDefaultMin;
  const started = performance.now();
  const stateRoot = o.stateRoot ?? instanceRoot();
  const { cards } = definitions;
  const { loadOrgMap } = await import('../../org/org-map.js');
  const org = loadOrgMap().org;
  const host = localHost();
  let agents = definitions.agents();
  if (o.agent) {
    const one = findAgent(agents, o.agent);
    agents = one ? [one] : [];
  }
  if (o.only) { const want = new Set(o.only.map(x => x.toLowerCase())); agents = agents.filter(a => want.has(a.id.toLowerCase())); }
  // trigger registry — opened read-only (no CREATE · no migration)
  let triggers: Shared['triggers'] = null;
  let close: Array<() => void> = [];
  try {
    const { triggerRegistryPath, listTriggers, listFires } = await import('../../loops/trigger-ledger-read.js');
    const { Database } = await import('bun:sqlite');
    const db = new Database(triggerRegistryPath(stateRoot), { readonly: true });
    close.push(() => db.close());
    // a busy writer (the trigger tick) made the read-only open throw SQLITE_BUSY → «등록된 트리거 없음» on a registered agent (12-05)
    try { db.exec('PRAGMA busy_timeout = 3000'); } catch { /* an old sqlite without the pragma still reads */ }
    const rows = listTriggers(db);
    triggers = { rows: rows.map(r => ({ graphId: r.graphId, stage: r.stage, lastStatus: r.lastStatus, lastAt: r.lastAt, lastWindow: r.lastWindow,
      ...(r.cron ? { cron: r.cron } : {}), ...(r.condition ? { condition: { cooldownMin: r.condition.cooldownMin } } : {}), ...(r.supervisor ? { supervisor: r.supervisor } : {}), ...(r.ops ? { ops: { owner: r.ops.owner } } : {}) })),
    fires: (g) => listFires(db, g, policy.fireRows * 10).map(f => ({ graphId: f.graphId, window: f.window, status: f.status, attempt: f.attempt, dispatchedAt: f.dispatchedAt, nextRetryAt: f.nextRetryAt, error: f.error })) };
  } catch { triggers = null; }
  const cursorDir = join(stateRoot, 'loop-dumps', '.cursor'); const stats: ReadStats = { bytes: 0, full: 0, incremental: 0 };
  const fromMs = now.getTime() - sinceMin * 60_000;
  let exec: ExecRow[] | null = null;
  try {
    const cp = join(cursorDir, '_exec.json'); const cur = loadCursor(cp);
    exec = readJsonlSince<ExecRow>(join(stateRoot, 'agent-rights', 'exec.jsonl'), cur, fromMs, policy.tailBytes, stats, CURSOR_ROWS); if (o.write !== false) saveCursor(cp, cur);
  } catch { exec = null; }
  let incidents: IncidentFact[] | null = null;
  try {
    const inc = await import('../../kit/incident/index.js');
    const p = inc.loadIncidentPolicy();
    if (p.policy) incidents = inc.readIncidents({ stateRoot, policy: p.policy }).map(i => ({ key: i.key, state: i.state, severity: i.meta.severity ?? '?', holder: i.meta.holder ?? i.owner,
      owner: i.owner, since: i.detectedAt, detail: i.meta.detail ?? '' }));
  } catch { incidents = null; }
  let store: MsgStore | null = null;
  try {
    const { defaultMsgStorePath } = await import('../../msg/msg-path.js');
    const path = o.msgPath ?? defaultMsgStorePath();
    if (existsSync(path)) {
      const { openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
      const opened = openMsgStoreReadOnly(path);
      store = opened;
      close.push(() => { try { opened.close(); } catch { /* closed */ } });
    }
  } catch { store = null; }
  const hostList = (o.hosts ?? '').split(',').map(h => h.trim()).filter(h => h && h !== host);
  const [logs, remote] = await Promise.all([
    o.logs === false ? Promise.resolve(null) : logsByAgent(agents.map(a => a.id), sinceMin, policy, stateRoot),
    hostList.length ? remoteDumps(hostList, `${Math.ceil(sinceMin)}m`, policy) : Promise.resolve({ loops: [], seats: [], errors: [] }),
  ]);
  let owed: Shared['owed'] = null;
  try {
    const { pendingOwnMail } = await import('../own-inbox.js');
    owed = (s, a) => pendingOwnMail(s, a, now.getTime(), Number.MAX_SAFE_INTEGER).map(m => ({ id: m.id, createdAt: m.createdAt, from: m.from, kind: m.kind ?? null, body: m.body }));
  } catch { owed = null; }
  const deskJobs = readDeskJobsReadOnly(stateRoot, deskRoot);
  const sh: Shared = { stateRoot, cards, definitions, now, fromMs, policy, triggers, exec, incidents, store, logs, deskJobs, org, host, owed, cursorDir, saveCursors: o.write !== false, stats };
  const loops: AgentDump[] = [];
  const hostErrors = [...remote.errors];
  for (const a of agents) {
    try { loops.push(buildAgentDump(agentFacts(sh, a), now, policy, sinceMin)); } catch (e) { hostErrors.push(`${host}/${a.id}: ${errMsg(e)}`); }
  }
  // coordinator seats: liaison-map actors of kind seat that supervise someone (down ≠ ∅) — the map declares them, never this file
  const seats: SeatDump[] = [];
  if (o.seats !== false && !o.agent) {
    try {
      const { loadLiaisonMap } = await import('../../kit/liaison/index.js');
      const map = loadLiaisonMap();
      for (const act of map?.actors.values() ?? []) {
        if (act.kind !== 'seat' || !act.down.length) continue;
        seats.push(buildSeatDump({ address: act.address, area: act.area, slaMin: act.slaMin, down: act.down, host, mail: mailFacts(store, [act.address], policy.mailRows),
          incidents: incidents ? incidents.filter(i => i.owner.toUpperCase() === act.address || i.holder.toUpperCase() === act.address) : null, kpis: Object.keys(act.kpis) }, now, policy));
      }
    } catch (e) { hostErrors.push(`${host}/seats: ${errMsg(e)}`); }
  }
  for (const c of close) c();
  close = [];
  const allLoops = [...loops, ...remote.loops]; const allSeats = [...seats, ...remote.seats];
  const at = now.toISOString();
  let dir: string | null = null;
  if (o.write !== false) {
    dir = o.out ?? join(stateRoot, 'loop-dumps', at.replace(/[:.]/gu, '-'));
    mkdirSync(dir, { recursive: true });
    const masks = policy.mask;
    const put = (name: string, text: string): void => writeFileSync(join(dir!, name), maskText(text, masks));
    const putJson = (name: string, v: unknown): void => writeFileSync(join(dir!, name), JSON.stringify(maskDeep(v, masks), null, 1));
    for (const d of allLoops) { const stem = dumpFileStem(d.identity.id, d.identity.host, host); put(`${stem}.md`, renderAgentMd(d, policy)); putJson(`${stem}.json`, d); }
    for (const s of allSeats) { const stem = `seat-${dumpFileStem(s.address, s.host, host)}`; put(`${stem}.md`, renderSeatMd(s, policy)); putJson(`${stem}.json`, s); }
    const rows = withGrades(indexRows(allLoops, allSeats, host), allLoops, now);
    const hosts = [host, ...hostList];
    put('index.md', renderIndexMd(rows, { at, sinceMin, hosts, hostErrors }));
    putJson('index.json', { v: 1, at, sinceMin, hosts, hostErrors, rows });
  }
  return { at, dir, sinceMin, hosts: [host, ...hostList], hostErrors, loops: allLoops, seats: allSeats, read: { ...stats, ms: Math.round(performance.now() - started) } };
}

/** COORD-PROBE-30M: the homeostasis grade per loop row (graphs/policies/coord-homeostasis.yaml · the seven vital signs on this dump alone ·
 *  fail-open: a refused table leaves the column «?»). */
function withGrades<R extends { address: string; kind: string; host?: string }>(rows: readonly R[], loops: readonly AgentDump[], now: Date): Array<R & { grade?: string }> {
  try {
    const k = require('../../kit/coord-homeostasis/index.js') as typeof import('../../kit/coord-homeostasis/index.js');
    const p = k.parseHomeostasisPolicy(readFileSync(join(resolve(cardsRoot(), '..', '..'), 'graphs', 'policies', 'coord-homeostasis.yaml'), 'utf8'));
    // keyed by host ⊕ address — the same address on two hosts keeps its own grade
    const key = (host: string | undefined, address: string): string => `${(host ?? '').toLowerCase()}|${address.toUpperCase()}`;
    const g = new Map(loops.map(d => [key(d.identity.host, d.identity.address), k.gradeCell(k.gradeOf(k.signsOf(k.vitalsOf(d, p, now), p, null, null), p))]));
    return rows.map(r => (r.kind === 'loop' ? { ...r, grade: g.get(key(r.host, r.address)) ?? '?' } : r));
  } catch { return [...rows]; }
}

export function registerDumpCommand(loop: Command): void {
  loop.command('dump').description('Dump every coordinator and loop agent at tab-level debug depth (read-only): identity · triggers · activity timeline (observe → decide → act → rc) · inbox · KPI · incidents · voice turns · the one «why is it not moving» line — ~/.elanous/loop-dumps/<at>/{index.md,<id>.md,<id>.json}')
    .option('--agent <id>', 'One loop agent only (id · address · old address)')
    .option('--since <dur>', 'Activity window (30m · 2h · 1d · ISO) — default graphs/policies/loop-dump.yaml since_default_min')
    .option('--json', 'Print the dumps as JSON on stdout (files are still written unless --no-write)')
    .option('--out <dir>', 'Output directory (default <state root>/loop-dumps/<at>)')
    .option('--hosts <list>', 'Also dump these remote hosts (comma list · `ssh <host> eln loop dump --json` in parallel, bounded)')
    .option('--no-write', 'Write no files (stdout only)')
    .option('--no-logs', 'Skip the `elanous logs` warn↑ query')
    .option('--no-seats', 'Skip the coordinator seats (liaison-map seats that supervise someone)')
    .option('--state-root <dir>', 'State root (default the instance state root)')
    .action(async (o: DumpOptions) => {
      try {
        const r = await runLoopDump(o);
        if (o.json) { console.log(JSON.stringify(maskDeep({ v: 1, at: r.at, dir: r.dir, sinceMin: r.sinceMin, hosts: r.hosts, hostErrors: r.hostErrors, loops: r.loops, seats: r.seats }, loadLoopDumpPolicy().mask))); return; }
        const suspects = [...r.loops.filter(d => d.stallSuspect).map(d => d.identity.address), ...r.seats.filter(s => s.stallSuspect).map(s => s.address)];
        const blocked = r.loops.filter(d => d.blocker.code !== 'ok').length;
        console.log(`${r.dir ? join(r.dir, 'index.md') : '(no files)'}`);
        console.log(`loop dump · 루프 ${r.loops.length} · 자리 ${r.seats.length} · 막힘 ${blocked} · ⚠ 멈춤 의심 ${suspects.length}${suspects.length ? ` (${suspects.join(', ')})` : ''}${r.hostErrors.length ? ` · ✕ ${r.hostErrors.length}` : ''} · 창 ${Math.round(r.sinceMin)}분`);
        if (o.agent && !r.loops.length) { console.error(`loop dump: no loop agent «${o.agent}»`); process.exitCode = 1; }
      } catch (e) { console.error(`loop dump: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
