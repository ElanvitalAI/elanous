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
//   C4  the live read port fetches main into the conductor's PRIVATE ref (refs/fleet-conductor-audit/main) on a real git pair: a
//       stale shared origin/main is read past (the landed row is seen) and left exactly where it was (#47197 r1 m1) · the shared
//       .git/FETCH_HEAD keeps its content and mtime (--no-write-fetch-head)
// No shadow mode.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { CONDUCTOR_MAIN_REF, liveMainSubjectsRead, loadFleetConductorPolicy, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-17T01:10:00.000Z');
const AUTH = 'ERROR: unexpected status 401 Unauthorized: Missing bearer or basic *** in header';
const NOTHING = 'Error: HQ relay mission: nothing to ship';
const row = (id: string, over: Record<string, unknown>) => ({
  id, version: '9.18.0', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: 'unclassified',
  status: 'carded', attempts: 0, at: '2026-12-16T05:00:00.000Z', triedHosts: [], cls: 'unclassified', goal: 'old text', host: 'hand-a', ...over,
});

function tick(dir: string, goals: Record<string, unknown>, subjects: readonly string[]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, autopsy: { ...shipped.autopsy, recardPerTick: 1 } };
  const evidence: string[] = [];
  const ports = {
    mainSubjectsRead: () => subjects,
    mainSubjects: () => { throw new Error('the on_main read never fetches'); },
    evidenceAdd: (_v: string, cell: string) => { evidence.push(cell); return true; },
  } as unknown as ConductorPorts;
  nodeRoute({ dir, now: NOW, runId: 'sim-rnrf', policy, ports });
  const l = readLedger({ dir });
  return { view: Object.fromEntries(Object.values(l.goals).map(g => [g.id, `${g.status} ${g.cls ?? '-'} a${g.attempts}`])), evidence };
}

export interface FixResult { readonly capped: Record<string, string>; readonly named: Record<string, string>; readonly onMain: { view: Record<string, string>; evidence: string[] }; readonly twoHits: string[]; readonly privateRef: { subjects: string[] | null; sharedMoved: boolean; privateIsNew: boolean; fetchHeadUntouched: boolean } }

export function runFixScene(root: string): FixResult {
  const capped = tick(join(root, 'capped'), {
    'AUTH-A': row('AUTH-A', { summary: AUTH }), 'AUTH-B': row('AUTH-B', { summary: AUTH, priority: 'P1' }),
  }, []).view;
  const named = tick(join(root, 'named'), {
    'AUTH-NAMED': row('AUTH-NAMED', { summary: AUTH, attempts: 1, cls: 'brain-auth-refused', why: 'brain-auth-refused · retries spent' }),
  }, []).view;
  const nts: Record<string, unknown> = {};
  for (const i of [1, 2, 3]) nts[`NTS-P0-${i}`] = row(`NTS-P0-${i}`, { summary: NOTHING, attempts: 3 });
  nts['NTS-ON-MAIN'] = row('NTS-ON-MAIN', { summary: NOTHING, priority: 'P2', attempts: 3 });
  const onMain = tick(join(root, 'onmain'), nts, ['[OP] NTS-ON-MAIN — 고침 (#47500)', '[OP] OTHER — x (#47501)']);
  const two: Record<string, unknown> = {
    'NTS-P1': row('NTS-P1', { summary: NOTHING, priority: 'P1', attempts: 3 }), 'NTS-P2': row('NTS-P2', { summary: NOTHING, priority: 'P2', attempts: 3 }),
  };
  const twoHits = tick(join(root, 'two'), two, ['[OP] NTS-P2 — b (#47502)', '[OP] NTS-P1 — a (#47503)']).evidence;
  return { capped, named, onMain, twoHits, privateRef: privateRefRead(join(root, 'git')) };
}

/** C4: a real remote ⊕ a clone whose shared origin/main is one commit behind — the live port reads the new subject through its
 *  private ref and leaves the shared ref untouched. */
function privateRefRead(root: string): FixResult['privateRef'] {
  const policy = loadFleetConductorPolicy();
  const g = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim', ...a], { cwd, encoding: 'utf8' });
  const remote = join(root, 'remote'); const clone = join(root, 'clone');
  mkdirSync(remote, { recursive: true });
  g(remote, 'init', '-q', '-b', policy.ship.base); g(remote, 'commit', '-q', '--allow-empty', '-m', '[OP] OLD — a (#1)');
  g(root, 'clone', '-q', '-o', policy.ship.remote, remote, clone);
  g(remote, 'commit', '-q', '--allow-empty', '-m', '[OP] NTS-LANDED — b (#2)');
  const shared = `refs/remotes/${policy.ship.remote}/${policy.ship.base}`;
  const before = g(clone, 'rev-parse', shared).stdout.trim();
  // the shared .git/FETCH_HEAD another fetch left (the train's) — content and mtime must survive the private fetch
  const fetchHead = join(clone, '.git', 'FETCH_HEAD');
  writeFileSync(fetchHead, 'TRAIN-FETCH-HEAD\n'); const mtime = statSync(fetchHead).mtimeMs;
  const subjects = liveMainSubjectsRead(clone, policy, 5);
  const fetchHeadUntouched = readFileSync(fetchHead, 'utf8') === 'TRAIN-FETCH-HEAD\n' && statSync(fetchHead).mtimeMs === mtime;
  return { subjects, sharedMoved: g(clone, 'rev-parse', shared).stdout.trim() !== before,
    privateIsNew: g(clone, 'rev-parse', CONDUCTOR_MAIN_REF).stdout.trim() === g(remote, 'rev-parse', 'HEAD').stdout.trim(), fetchHeadUntouched };
}

export const EXPECTED: FixResult = {
  capped: { 'AUTH-A': 'routed brain-auth-refused a1', 'AUTH-B': 'carded unclassified a0' },
  named: { 'AUTH-NAMED': 'routed brain-auth-refused a2' },
  onMain: {
    view: {
      'NTS-P0-1': 'carded relay-nothing-to-ship a3', 'NTS-P0-2': 'carded relay-nothing-to-ship a3', 'NTS-P0-3': 'carded relay-nothing-to-ship a3',
      'NTS-ON-MAIN': 'failed relay-nothing-to-ship:on-main a3',
    },
    evidence: ['NTS-ON-MAIN'],
  },
  twoHits: ['NTS-P1'],
  privateRef: { subjects: ['[OP] NTS-LANDED — b (#2)', '[OP] OLD — a (#1)'], sharedMoved: false, privateIsNew: true, fetchHeadUntouched: true },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECARD-NAMED-RETRY-FIX',
  title: 'Retry rows with attempts left are never named (in turn under the cap) · a row named «retries spent» early is retried again · on-main reads every row without a fetch, writes ≤ cap',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const got = runFixScene(ctx.universeRoot);
    ctx.recorder.event('recard-named-retry-fix', { ...got });
    return JSON.stringify(got) === JSON.stringify(EXPECTED)
      ? { ok: true }
      : { ok: false, reason: 'recard named retry fix', diff: `expected ${JSON.stringify(EXPECTED)} got ${JSON.stringify(got)}` };
  },
}];
