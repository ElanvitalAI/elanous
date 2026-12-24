// SIM-WORLD supervisors · RECARD-NAMED-RETRY-FIX (0.4.18 P0 · 12-17 10:0x · after #47173's first live tick).
// S: first tick after #47173 — recarded 24 (bounded, right) but the reclassify loop NAMED every other retry row that still had
//    attempts («<cls> · retries spent»: nothing-to-ship 146 · auth 86 · HQ identity 12 · saturated 8), and a named row is never
//    retried (the retry needs c.cls ≠ g.cls); on-main → judge 0 (the check read only the same first recard_per_tick rows each tick)
//    and the on_main read fetched the shared origin/main every tick (12-15 #46676 — the train's ref lock).
// Drives the REAL route node (nodeRoute → recardFixed) with the SHIPPED classes and recard_per_tick = 1 (so the bound is visible):
//   C1  two retry rows with attempts left, cap 1 → one re-authored · the other stays «unclassified» (not named)
//   C2  a row named «brain-auth-refused · retries spent» with attempts left → a retry row again (in turn · inside the cap)
//   C3  on-main: the P0 rows main does not name never crowd out a P2 row main names → that row goes to the judge path (read all ·
//       write ≤ cap; two rows on main, cap 1 → only the higher priority written) · the fetching harvest port throws here
//   C4  log the local tracking ref with Git tracing enabled, including any fetch calls.
//   C5  25 matches after 24 misses, last match highest priority. Overflow waits for evidence.
//   C6  empty input leaves the ledger untouched.
// No shadow mode.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { liveMainSubjectsRead, loadFleetConductorPolicy, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-17T01:10:00.000Z');
const AUTH = 'ERROR: unexpected status 401 Unauthorized: Missing bearer or basic *** in header';
const NOTHING = 'Error: HQ relay mission: nothing to ship';
const row = (id: string, over: Record<string, unknown>) => ({
  id, version: '9.18.0', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'unclassified',
  status: 'carded', attempts: 0, at: '2026-12-16T05:00:00.000Z', triedHosts: [], cls: 'unclassified', goal: 'old text', ...over,
});

function tick(dir: string, goals: Record<string, unknown> | null, subjects: readonly string[], cap = 1) {
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'ledger.json');
  if (goals) writeFileSync(ledger, JSON.stringify({ goals, batches: {}, pregates: {} }));
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, autopsy: { ...shipped.autopsy, recardPerTick: cap } };
  const evidence: string[] = [];
  let reads = 0;
  const ports = {
    mainSubjectsRead: () => { reads++; return subjects; },
    mainSubjects: () => { throw new Error('the on_main read never fetches'); },
    evidenceAdd: (_v: string, cell: string) => { evidence.push(cell); return true; },
  } as unknown as ConductorPorts;
  nodeRoute({ dir, now: NOW, runId: 'sim-rnrf', policy, ports });
  const l = readLedger({ dir });
  return { view: Object.fromEntries(Object.values(l.goals).map(g => [g.id, `${g.status} ${g.cls ?? '-'} a${g.attempts}`])), evidence, reads };
}

export interface FixResult {
  readonly capped: Record<string, string>;
  readonly named: Record<string, string>[];
  readonly onMain: ReturnType<typeof tick>;
  readonly twoHits: string[];
  readonly local: { subjects: string[] | null; commands: string[] };
  readonly bulk: { writes: string[]; waiting: string | undefined; next: string[] };
  readonly empty: ReturnType<typeof tick> & { ledgerWritten: boolean };
}

export function runFixScene(root: string): FixResult {
  const capped = tick(join(root, 'capped'), {
    'AUTH-A': row('AUTH-A', { summary: AUTH }), 'AUTH-B': row('AUTH-B', { summary: AUTH, priority: 'P1' }),
  }, []).view;
  const namedDir = join(root, 'named');
  const early = { summary: AUTH, attempts: 1, cls: 'brain-auth-refused', why: 'brain-auth-refused · retries spent' };
  const named = [tick(namedDir, {
    'AUTH-LATER': row('AUTH-LATER', { ...early, priority: 'P2' }), 'AUTH-NAMED': row('AUTH-NAMED', early),
  }, []).view, tick(namedDir, null, []).view];
  const nts: Record<string, unknown> = {};
  for (const i of [1, 2, 3]) nts[`NTS-P0-${i}`] = row(`NTS-P0-${i}`, { summary: NOTHING, attempts: 3 });
  nts['NTS-ON-MAIN'] = row('NTS-ON-MAIN', { summary: NOTHING, priority: 'P2', attempts: 3 });
  const onMain = tick(join(root, 'onmain'), nts, ['[OP] NTS-ON-MAIN — 고침 (#47500)', '[OP] OTHER — x (#47501)']);
  const two: Record<string, unknown> = {
    'NTS-P1': row('NTS-P1', { summary: NOTHING, priority: 'P1', attempts: 3 }), 'NTS-P2': row('NTS-P2', { summary: NOTHING, priority: 'P2', attempts: 3 }),
  };
  const twoHits = tick(join(root, 'two'), two, ['[OP] NTS-P2 — b (#47502)', '[OP] NTS-P1 — a (#47503)']).evidence;
  const dir = join(root, 'bulk');
  const goals: Record<string, unknown> = {};
  const subjects: string[] = [];
  for (let i = 0; i < 24; i++) goals[`MISS-${i}`] = row(`MISS-${i}`, { summary: NOTHING, attempts: 3 });
  for (let i = 0; i <= 24; i++) {
    const id = `HIT-${i}`;
    goals[id] = row(id, { summary: NOTHING, priority: i === 24 ? 'P0' : 'P2' });
    subjects.push(`[OP] ${id} (#${50000 + i})`);
  }
  const first = tick(dir, goals, subjects, 24);
  const bulk = { writes: first.evidence, waiting: first.view['HIT-23'], next: tick(dir, null, subjects, 24).evidence };
  const emptyDir = join(root, 'empty');
  const empty = { ...tick(emptyDir, null, []), ledgerWritten: existsSync(join(emptyDir, 'ledger.json')) };
  return { capped, named, onMain, twoHits, local: localRead(join(root, 'git')), bulk, empty };
}

function localRead(root: string): FixResult['local'] {
  const policy = loadFleetConductorPolicy();
  const g = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...a], { cwd, encoding: 'utf8' });
  const remote = join(root, 'remote'); const clone = join(root, 'clone');
  mkdirSync(remote, { recursive: true });
  g(remote, 'init', '-q', '-b', policy.ship.base); g(remote, 'commit', '-q', '--allow-empty', '-m', '[OP] OLD — a (#1)');
  g(root, 'clone', '-q', '-o', policy.ship.remote, remote, clone);
  g(remote, 'commit', '-q', '--allow-empty', '-m', '[OP] NTS-LANDED — b (#2)');
  g(clone, 'commit', '-q', '--allow-empty', '-m', '[OP] LOCAL — c (#3)');
  const trace = join(root, 'commands.jsonl');
  const prior = process.env.GIT_TRACE2_EVENT;
  try {
    process.env.GIT_TRACE2_EVENT = trace;
    const subjects = liveMainSubjectsRead(clone, policy, 5);
    const commands = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(e => e.event === 'cmd_name').map(e => e.name);
    return { subjects, commands };
  } finally {
    if (prior === undefined) delete process.env.GIT_TRACE2_EVENT;
    else process.env.GIT_TRACE2_EVENT = prior;
  }
}

// A missing tip in a partial clone forces Git's object reader to consult the promisor.
// Its remote is an absent local path: even the positive control cannot contact a network.
function missingPromisorRead(root: string) {
  mkdirSync(root, { recursive: true });
  const policy = loadFleetConductorPolicy();
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`promisor fixture expected git ${args[0]} to succeed, observed ${r.status}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q');
  git('-c', 'user.name=sim', '-c', 'user.email=sim@sim', 'commit', '-q', '--allow-empty', '-m', 'missing tip');
  const sha = git('rev-parse', 'HEAD');
  git('update-ref', `refs/remotes/${policy.ship.remote}/${policy.ship.base}`, sha);
  git('config', 'core.repositoryformatversion', '1');
  git('config', 'extensions.partialClone', policy.ship.remote);
  git('config', `remote.${policy.ship.remote}.url`, join(root, 'absent-remote'));
  git('config', `remote.${policy.ship.remote}.promisor`, 'true');
  git('config', `remote.${policy.ship.remote}.partialclonefilter`, 'blob:none');
  unlinkSync(join(root, '.git', 'objects', sha.slice(0, 2), sha.slice(2)));
  const commands = (trace: string) => readFileSync(trace, 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(e => e.event === 'cmd_name').map(e => e.name as string);
  const trace = join(root, 'product-trace.jsonl');
  const prior = process.env.GIT_TRACE2_EVENT;
  let subjects: string[] | null;
  try {
    process.env.GIT_TRACE2_EVENT = trace;
    subjects = liveMainSubjectsRead(root, policy, 5);
  } finally {
    if (prior === undefined) delete process.env.GIT_TRACE2_EVENT;
    else process.env.GIT_TRACE2_EVENT = prior;
  }
  const observed = commands(trace);
  // Positive control proves the missing object really triggers lazy fetching on this Git.
  const controlTrace = join(root, 'control-trace.jsonl');
  const env: Record<string, string | undefined> = { ...process.env, GIT_TRACE2_EVENT: controlTrace };
  delete env.GIT_NO_LAZY_FETCH;
  spawnSync('git', ['log', '--first-parent', '-n', '5', '--format=%s', `refs/remotes/${policy.ship.remote}/${policy.ship.base}`, '--'], { cwd: root, env: env as NodeJS.ProcessEnv, encoding: 'utf8' });
  return { subjects, observed, control: commands(controlTrace) };
}

export const EXPECTED: FixResult = {
  capped: { 'AUTH-A': 'routed brain-auth-refused a1', 'AUTH-B': 'carded unclassified a0' },
  named: [
    { 'AUTH-LATER': 'carded brain-auth-refused a1', 'AUTH-NAMED': 'routed brain-auth-refused a2' },
    { 'AUTH-LATER': 'routed brain-auth-refused a2', 'AUTH-NAMED': 'routed brain-auth-refused a2' },
  ],
  onMain: {
    view: {
      'NTS-P0-1': 'carded relay-nothing-to-ship a3', 'NTS-P0-2': 'carded relay-nothing-to-ship a3', 'NTS-P0-3': 'carded relay-nothing-to-ship a3',
      'NTS-ON-MAIN': 'failed relay-nothing-to-ship:on-main a3',
    },
    evidence: ['NTS-ON-MAIN'], reads: 1,
  },
  twoHits: ['NTS-P1'],
  local: { subjects: ['[OP] OLD — a (#1)'], commands: ['log'] },
  bulk: { writes: ['HIT-24', ...Array.from({ length: 23 }, (_, i) => `HIT-${i}`)], waiting: 'carded unclassified a0', next: ['HIT-23'] },
  empty: { view: {}, evidence: [], reads: 0, ledgerWritten: false },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECARD-NAMED-RETRY-FIX',
  title: 'Retry rows with attempts left are never named (in turn under the cap) · a row named «retries spent» early is retried again · on-main reads every row without a fetch, writes ≤ cap',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runFixScene(ctx.universeRoot);
    const missing = missingPromisorRead(join(ctx.universeRoot, 'missing-promisor'));
    ctx.recorder.event('recard-named-retry-fix', { ...got, missing });
    const cases = [
      { part: 'C1.1 retry with attempts left must remain unnamed', event: got.capped['AUTH-B'], expect: EXPECTED.capped['AUTH-B'] },
      { part: 'C1.2 prematurely named retries return in turn', event: got.named.map(v => Object.values(v)), expect: EXPECTED.named.map(v => Object.values(v)) },
      { part: 'C1.3 all on-main candidates are read and writes capped', event: [got.onMain.view['NTS-ON-MAIN'], got.onMain.evidence, got.twoHits, got.bulk.writes.length, got.bulk.writes[0], got.bulk.waiting, got.bulk.next], expect: [EXPECTED.onMain.view['NTS-ON-MAIN'], EXPECTED.onMain.evidence, EXPECTED.twoHits, EXPECTED.bulk.writes.length, EXPECTED.bulk.writes[0], EXPECTED.bulk.waiting, EXPECTED.bulk.next] },
      { part: 'C1.4 local main read must not fetch', event: { local: got.local, missing: { subjects: missing.subjects, commands: missing.observed, controlFetch: missing.control.includes('fetch') } }, expect: { local: EXPECTED.local, missing: { subjects: null, commands: ['log'], controlFetch: true } } },
      { part: 'E1.1 two retry rows at cap one', event: got.capped, expect: EXPECTED.capped },
      { part: 'U1.1 three P0 misses and one P2 on-main hit at cap one', event: [Object.values(got.onMain.view), got.onMain.evidence, got.onMain.reads], expect: [Object.values(EXPECTED.onMain.view), EXPECTED.onMain.evidence, EXPECTED.onMain.reads] },
      { part: 'existing scene checks', event: got, expect: EXPECTED },
    ];
    const failures = cases.filter(c => JSON.stringify(c.event) !== JSON.stringify(c.expect))
      .map(c => `${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.event)}`);
    // The sim receipt retains only the first LF-delimited diff line; Unicode line separators
    // keep each independent failure visible in the receipt and to line-oriented consumers.
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
