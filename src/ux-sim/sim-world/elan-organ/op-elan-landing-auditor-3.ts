import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { readAudits, runAudit, type ActRunner } from '../../../kit/landing-audit/live.js';
import { loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { REQUEST_EXIT, requestRepair } from '../../../land-graph/repair-request.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-09T00:30:00Z');
const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40), E = 'e'.repeat(40), F = 'f'.repeat(40);

/** An origin that lists branches and pull refs · an installed copy's folder that is not a repository. */
function world(root: string) {
  const origin = join(root, 'origin.git'); const clone = join(root, 'clone');
  execFileSync('git', ['init', '-q', '--bare', origin]); execFileSync('git', ['init', '-q', clone]);
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: clone });
  const ref = (name: string, sha: string) => { mkdirSync(join(origin, name, '..'), { recursive: true }); writeFileSync(join(origin, name), sha + '\n'); };
  ref('refs/heads/A/twin', A); ref('refs/heads/OP/fix', A); ref('refs/pull/101/head', A); // another PR's branch has the same tip and comes first
  ref('refs/pull/102/head', B);                                  // the branch is deleted, the pull ref stays
  ref('refs/heads/OP/moved', E); ref('refs/pull/103/head', E);   // refused at C, pushed again since — and somebody else's branch still stands at C
  ref('refs/heads/OP/old-copy', C);
  ref('refs/heads/OP/ratchet', D); ref('refs/pull/104/head', D); // the lane does not take a ratchet violation: its repair cell waits, and nobody runs it
  ref('refs/heads/OP/one', F); ref('refs/heads/OP/two', F); ref('refs/pull/105/head', F); // two branches, and the list does not know this PR
  return clone;
}
function hour(root: string, now: number) {
  const tick = join(root, 'loop-agents/run-doctor/last-tick.json'); mkdirSync(join(tick, '..'), { recursive: true });
  writeFileSync(tick, '{}'); utimesSync(tick, new Date(now), new Date(now));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const row = (pr: number, head: string, cls: string, why: string, min: number) => ['refused', 'decision'].map(event =>
    JSON.stringify({ at: new Date(now - min * 60_000).toISOString(), mode: 'live', event, action: 'refuse', cls, why, pr, head })).join('\n');
  writeFileSync(join(root, 'land-graph/ledger.jsonl'), [row(101, A, 'merge-conflict', 'needs-merge', 14), row(102, B, 'merge-conflict', 'needs-merge', 13),
    row(103, C, 'merge-conflict', 'needs-merge', 12), row(104, D, 'ratchet-preflight', 'ratchet=1', 11), row(105, F, 'ratchet-preflight', 'ratchet=1', 10)].join('\n') + '\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ELAN-LANDING-AUDITOR-3',
  title: 'A repair the landing audit orders reaches the repair lane, on the own branch of that PR at the audited head',
  async run(ctx) {
    const root = ctx.universeRoot; const repoDir = world(root); const policy = loadRepairPolicy()!;
    const list = snapshotPath(root, { slug: null, cwd: repoDir }); mkdirSync(join(list, '..'), { recursive: true });
    writeFileSync(list, JSON.stringify({ v: 1, fetchedAt: T0, prs: [[101, 'OP/fix'], [102, 'OP/gone'], [103, 'OP/moved'], [104, 'OP/ratchet']].map(([number, headRefName]) => ({ number, headRefName })) }));
    const now = T0; const knocks: string[] = [];
    // the installed door: the request the CLI verb makes, with its exit codes · messages are delivered
    const door: ActRunner = argv => {
      if (argv.slice(0, 3).join(' ') !== 'land repair one') return { rc: 0, out: 'posted' };
      const at = (flag: string) => argv[argv.indexOf(flag) + 1]!;
      knocks.push(`${argv[3]} ${at('--branch')}`);
      const a = requestRepair({ stateRoot: root, pr: Number(argv[3]), head: at('--head'), branch: at('--branch'), policy, now: new Date(now), openCells: ['LAND-REPAIR-104'] });
      return { rc: REQUEST_EXIT[a.result], out: a.why };
    };
    const repairs = (state = root) => readAudits(state).at(-1)!.acts.filter(a => a.act === 'repair-one').map(a => `${a.pr} ${a.rc} ${a.out!.split(/[ :]/u)[0]}`).sort();
    const wrong = (what: string, seen: unknown) => ({ ok: false as const, diff: `${what}: ${JSON.stringify(seen)}` });

    // 1. The order reaches the lane under the PR's own branch; a moved, deleted or unnamed twin branch is named, never guessed.
    hour(root, now); runAudit({ stateRoot: root, nowMs: now, repoDir, run: door });
    ctx.recorder.event('op.landing-repairs', { repairs: repairs(), knocks });
    if (JSON.stringify(repairs()) !== JSON.stringify(['101 0 first', '102 null branch-unknown', '103 null head-moved', '104 5 cell-waiting', '105 null branch-ambiguous'])) return wrong('audit', repairs());
    if (JSON.stringify([...knocks].sort()) !== JSON.stringify(['101 OP/fix', '104 OP/ratchet'])) return wrong('knocks', knocks);
    const lane = await repairRun({ stateRoot: root, now: new Date(now + 60_000), policy, incident: null, behind: () => 0, post() {},
      prs: [{ number: 101, head: A, headRef: 'OP/fix', base: 'main', state: 'OPEN', draft: false, title: 'fix', author: 'x', files: [] }],
      repair: t => ({ pr: t.pr, head: t.head, result: 'repaired', why: 'merged main', newHead: 'f'.repeat(40) }) });
    if (lane.outcomes[0]?.pr !== 101 || !readFileSync(join(root, 'land-graph/repair-wake.json'), 'utf8').includes(A)) return wrong('lane', lane.outcomes);
    // 2. From a folder that is not a repository (the installed package folder): unreadable is not «no branch», and nothing is ordered blind.
    const lost = join(root, 'lost'); const folder = join(root, 'package'); mkdirSync(folder, { recursive: true }); knocks.length = 0;
    hour(lost, now); runAudit({ stateRoot: lost, nowMs: now, repoDir: folder, run: door });
    const blind = repairs(lost);
    if (blind.length !== 5 || blind.some(x => !x.endsWith(' null branch-unread')) || knocks.length) return wrong('unreadable repository', { blind, knocks });
    return { ok: true };
  },
}];
