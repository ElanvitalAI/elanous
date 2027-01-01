// Done-when: A capsule placed on a preemptible host (resource fact — never a host name) is launched in ship mode (ELANOUS_CAPSULE_SHIP=hq) and its goal has no push / `gh pr create` step; a permanent host's capsule is untouched.
// Done-when: A ship-mode capsule ends with its work on a LOCAL branch (no push, no gh) and names it on its envelope (CAPSULE_SHIP).
// Done-when: The HQ conductor's harvest fetches that branch, pushes it and opens the draft PR with HQ's own remote, then queues the pregate (done → harvested → pregate queued).
// Done-when: A spot capsule on an older build that died at open-pr with its branch kept (the 12-04 shape) is shipped the same way; a ship that keeps failing is carded after ship.retry_max.
// Done-when: The spot hand proof counts an HQ-shipped PR as that batch's done ⊕ PR.
//
// SPOT-SHIP-VIA-HQ (0.4.5 P0 · 12-04 live: spot batch fc-202612041328-1spot passed implement · gate · judge, then open-pr died «gh:
// command not found» — a spot image has no gh and no GitHub login, and GitHub credentials are never copied between hosts). The scene
// walks the REAL fleet-conductor place / harvest node bodies over the shipped policy and the REAL capsule ship step (shipLocal ·
// endAfterShip) against real git repos in the universe: «spot» fleet checkout → «HQ» checkout → a bare «origin». The ship port is the
// git half of the live port (fetch → push · never forced) with the PR number as a literal (no GitHub). Live by default — no shadow mode.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, shippedOf, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { endAfterShip, loadShipToHqPolicy, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-15T01:00:00Z');
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
const SPOT = 'spot-sim-1';
const PERM = 'hand-perm';
const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } });
const batchOut = (envelopes: Array<{ id: string; state: string; summary: string }>) => `batch summary line\n${JSON.stringify({ plan: { slots: { slots: 2 } }, envelopes })}`;

export interface SpotShipResult {
  readonly place: Array<{ host: string; env: Record<string, string>; pushStep: boolean; hqStep: boolean }>;
  readonly capsule: { line: string; branchHead: string | null; replyLine: boolean };
  readonly harvest: { goal: string; pr: number | null; pregate: string | null; shipHead: boolean; originHead: boolean; shipped: Record<string, string> | null };
  readonly permanent: { goal: string };
  readonly stranded: { goal: string; pregate: string | null; branch: string | null };
  readonly failing: { statuses: string[]; cls: string | null };
  readonly proof: unknown;
}

export async function runSpotShipScene(universe: string): Promise<SpotShipResult> {
  const policy = loadFleetConductorPolicy();
  const shipPolicy = loadShipToHqPolicy(workerFleetPolicyPath());
  // ── three real repos: origin (bare · GitHub's stand-in) · the spot host's fleet checkout · the HQ checkout ──
  const origin = join(universe, 'origin.git'); const spot = join(universe, 'spot-fleet-repo'); const hq = join(universe, 'hq');
  mkdirSync(origin, { recursive: true }); git(origin, ['init', '-q', '--bare', '-b', 'main']);
  mkdirSync(spot, { recursive: true }); git(spot, ['init', '-q', '-b', 'main']);
  writeFileSync(join(spot, 'README.md'), 'base\n'); git(spot, ['add', '-A']); git(spot, ['commit', '-q', '-m', 'base']);
  git(spot, ['remote', 'add', 'origin', origin]); git(spot, ['push', '-q', 'origin', 'main']);
  git(universe, ['clone', '-q', origin, hq]);
  const baseSha = git(spot, ['rev-parse', 'HEAD']).trim();

  // ── the conductor: one goal on the spot host, one on a permanent host ──
  const cdir = join(universe, 'conductor'); mkdirSync(cdir, { recursive: true });
  const goalText = (id: string) => writeGoal({ id, version: '0.4.5', priority: 'P0', title: `${id} title`, done: `${id} works`, kind: 'implement', world: 'fleet' }, `${id} brief`, policy);
  const goal = (id: string, at: number): GoalRow => ({ id, version: '0.4.5', kind: 'implement', world: 'fleet', priority: 'P0', title: `${id} title`, done: `${id} works`,
    route: 'goal', why: 'small cell', status: 'verified', attempts: 0, at: ago(at), triedHosts: [], goal: goalText(id), brain: 'template' });
  writeFileSync(join(cdir, 'ledger.json'), JSON.stringify({ goals: { 'SHIP-CELL': goal('SHIP-CELL', 60) }, batches: {}, pregates: {} }));
  const launches: Array<{ host: string; batch: string; goals: readonly BatchGoalRow[]; env: Record<string, string> }> = [];
  const batchText: Record<string, string> = {};
  const shipCalls: string[] = [];
  let shipFails = false;
  let hosts = [SPOT];
  const ports: ConductorPorts = {
    boards: () => ['0.4.5'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
    hosts: (purpose) => (purpose === 'ta-launch' ? hosts : purpose === 'pregate' ? ['gate-a'] : []),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host, batch, goals, env) => { launches.push({ host, batch, goals, env: { ...env } }); return { ok: true, detail: 'launched' }; },
    readBatch: (_host, batch) => batchText[batch] ?? null,
    pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
    // the resource fact (the guardian's spot row) — never the host name pattern
    preemptible: (host) => ({ [SPOT]: true, 'spot-old': true } as Record<string, boolean>)[host] === true,
    // the git half of the live port: fetch the branch from the host's fleet checkout into HQ, push it (never forced) · PR = a literal
    shipToHq: ({ host, branch, goalId }) => {
      shipCalls.push(`${host}:${branch}`);
      if (shipFails) return { ok: false, detail: 'fetch: ssh: connect to host spot-gone port 22: Connection timed out' };
      try {
        git(hq, ['fetch', '-q', spot, `+refs/heads/${branch}:${policy.ship.fetchRefPrefix}${goalId}`]);
        const head = git(hq, ['rev-parse', `${policy.ship.fetchRefPrefix}${goalId}`]).trim();
        git(hq, ['push', '-q', policy.ship.remote, `${head}:refs/heads/${branch}`]);
        return { ok: true, pr: 9001 + shipCalls.length - 1, head };
      } catch (e) { return { ok: false, detail: String(e).slice(0, 200) }; }
    },
  };
  const d = (min: number): ConductorDeps => ({ now: new Date(NOW.getTime() + min * 60_000), dir: cdir, runId: 'sim', policy, ports });

  // ① place on the spot host → ship env ⊕ goal without the push / PR step
  nodePlace(d(0));
  // ② the permanent host: a second goal there keeps the codex-host shape (no ship env · its own PR step)
  const l0 = readLedger(d(0)); l0.goals['PERM-CELL'] = goal('PERM-CELL', 50); writeFileSync(join(cdir, 'ledger.json'), JSON.stringify(l0));
  hosts = [PERM]; nodePlace(d(1)); hosts = [SPOT];
  const place = launches.map(x => ({ host: x.host, env: x.env, pushStep: x.goals.some(g => g.goal.includes('gh pr create')), hqStep: x.goals.some(g => g.goal.includes('HQ conductor pushes your commit')) }));

  // ③ the capsule on the spot host: the child changed a file without committing (the no-PR runtime) → the REAL ship step
  writeFileSync(join(spot, 'feature.ts'), 'export const shipped = true;\n');
  const end = { state: 'done' as const, turns: 1, sessionId: null, reply: 'graph worktree-completed · engine graph', reason: 'done' };
  const s = shipLocal({ id: 'cap-sim-1', goalId: 'SHIP-CELL', goal: 'SHIP-CELL — implement', baseSha, end, policy: shipPolicy, git: (args) => git(spot, [...args]) });
  const after = endAfterShip(end, s);
  const capsule = { line: s.line.replace(/head=[0-9a-f]+/, 'head=<sha>'), branchHead: s.head ? git(spot, ['rev-parse', `refs/heads/${s.branch}`]).trim() === s.head ? 'local branch at head' : 'mismatch' : null,
    replyLine: after.reply.endsWith(s.line) && after.state === 'done' };
  const spotBatch = launches.find(x => x.host === SPOT)!.batch;
  const permBatch = launches.find(x => x.host === PERM)!.batch;
  batchText[spotBatch] = batchOut([{ id: 'SHIP-CELL', state: 'done', summary: after.reply }]);
  batchText[permBatch] = batchOut([{ id: 'PERM-CELL', state: 'done', summary: 'graph worktree-completed · engine graph (no PR)' }]);

  // ④ HQ harvest: ship → push → draft PR → pregate queued · the permanent host's PR-less done stays an autopsy
  nodeHarvest(d(30)); const h = await nodeShipRound(d(30));
  const l1 = readLedger(d(30));
  const g1 = l1.goals['SHIP-CELL']!;
  const harvest = { goal: g1.status, pr: g1.pr ?? null, pregate: l1.pregates[String(g1.pr)]?.state ?? null, shipHead: g1.ship?.head === s.head,
    originHead: git(origin, ['rev-parse', `refs/heads/${s.branch}`]).trim() === s.head, shipped: h.shipped };
  const permanent = { goal: l1.goals['PERM-CELL']!.status };

  // ⑤ the 12-04 shape: an older spot build tried its own PR, died at open-pr with the branch kept, and the goal was carded
  git(spot, ['branch', '-q', 'self-impl/old-shape-r1', s.head!]);
  l1.goals['OLD-CELL'] = { ...goal('OLD-CELL', 40), status: 'carded', cls: 'unclassified', batch: 'fc-old', host: 'spot-old',
    summary: 'incomplete blocked · stage error is not a terminal of the graph · kinds agent 1 · gate 2 · git 2 · judge 1 · draft PR 생성 실패(worktree·branch 보존 · self-impl/old-shape-r1 · /home/u/.elanous/worktrees/capsule-x/y.worktrees/self-impl-old' };
  // ⑥ one more whose host is gone: the ship keeps failing → carded after ship.retry_max
  l1.goals['GONE-CELL'] = { ...goal('GONE-CELL', 30), status: 'carded', cls: 'unclassified', batch: 'fc-gone', host: SPOT, summary: 'done · CAPSULE_SHIP GONE-CELL branch=capsule/gone head=0123456789ab' };
  writeFileSync(join(cdir, 'ledger.json'), JSON.stringify(l1));
  nodeHarvest(d(31)); await nodeShipRound(d(31));
  const l2 = readLedger(d(31));
  const old = l2.goals['OLD-CELL']!;
  const stranded = { goal: old.status, pregate: l2.pregates[String(old.pr)]?.state ?? null, branch: old.ship?.branch ?? null };
  // GONE-CELL got the shared repo's branch? no — capsule/gone does not exist on the spot repo, so the ship fails for real
  const statuses = [l2.goals['GONE-CELL']!.status];
  shipFails = true;
  for (let i = 2; i <= policy.ship.retryMax; i++) { nodeHarvest(d(31 + i)); await nodeShipRound(d(31 + i)); statuses.push(readLedger(d(31 + i)).goals['GONE-CELL']!.status); }
  const lEnd = readLedger(d(40));
  const failing = { statuses, cls: lEnd.goals['GONE-CELL']!.cls ?? null };

  // ⑦ the spot hand proof: the HQ-shipped PR is that batch's done ⊕ PR
  const proof = shippedOf(lEnd, SPOT, spotBatch);
  return { place, capsule, harvest, permanent, stranded, failing, proof };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-SHIP-VIA-HQ',
  title: 'A preemptible capsule never pushes or opens a PR — its local branch is fetched, pushed and opened as a draft PR by HQ, then harvested into a pregate',
  async run(ctx) {
    ctx.recorder.step('spot-ship-via-hq');
    const r = await runSpotShipScene(ctx.universeRoot);
    const checks = [
      { ok: eq(r.place, [{ host: 'spot-sim-1', env: { ELANOUS_CAPSULE_SHIP: 'hq', ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1' }, pushStep: false, hqStep: true }, { host: 'hand-perm', env: { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1' }, pushStep: true, hqStep: false }]), reason: 'the preemptible capsule was not launched in ship mode without the push/PR step (or the permanent host changed)' },
      { ok: eq(r.capsule, { line: 'CAPSULE_SHIP SHIP-CELL branch=capsule/cap-sim-1 head=<sha>', branchHead: 'local branch at head', replyLine: true }), reason: 'the capsule did not leave its work on a local branch named on its envelope' },
      { ok: eq(r.harvest, { goal: 'done', pr: 9001, pregate: 'queued', shipHead: true, originHead: true, shipped: { 'SHIP-CELL': '#9001' } }), reason: 'HQ did not push the branch, open the PR and queue the pregate' },
      { ok: eq(r.permanent, { goal: 'autopsy' }), reason: 'a permanent host without a PR was shipped instead of autopsied' },
      { ok: eq(r.stranded, { goal: 'done', pregate: 'queued', branch: 'self-impl/old-shape-r1' }), reason: 'the 12-04 stranded shape (open-pr died, branch kept) was not shipped' },
      { ok: eq(r.failing, { statuses: ['ship', 'ship', 'card'], cls: 'hq-ship' }), reason: 'a ship that keeps failing was not carded after ship.retry_max' },
      { ok: eq(r.proof, [{ id: 'SHIP-CELL', state: 'done', pr: 9001 }]), reason: 'the hand proof does not see the HQ-shipped PR' },
    ];
    for (const check of checks) ctx.recorder.event('spot-ship-via-hq.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 1500)}`, reason: failed.reason } : { ok: true };
  },
}, {
  id: 'RUN-RECORDS-STAY-WITH-THE-BODY',
  title: 'A body that ran a graph in its checkout delivers only its change',
  async run(ctx) {
    const policy = loadShipToHqPolicy(workerFleetPolicyPath()), end = { state: 'done' as const, turns: 1, sessionId: null, reply: '', reason: 'done' };
    const deliver = (name: string, committed: boolean) => {
      const repo = join(ctx.universeRoot, name), put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
      put('.gitignore', readFileSync(join(import.meta.dir, '../../../../.gitignore'), 'utf8'));   // the file every checkout of a body has
      git(repo, ['init', '-q']); git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', 'main']);
      const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();
      git(repo, ['update-ref', 'refs/remotes/origin/main', baseSha]);
      put('src/change.ts', 'export const changed = true;\n');
      if (committed) { git(repo, ['add', 'src']); git(repo, ['commit', '-q', '-m', 'the change']); }
      for (const file of ['run.json', 'run.events.jsonl', 'run.json.graph/graph.yaml']) put(`graph-runs/supply-refill/${file}`, '{}\n');
      const s = shipLocal({ id: name, goalId: 'CELL', goal: 'CELL', baseSha, end, policy, git: args => git(repo, [...args]) });
      if (!s.head) return { files: [s.line], commits: 'none' };
      return { files: git(repo, ['diff', '--name-only', baseSha, s.head!]).trim().split('\n'), commits: git(repo, ['rev-list', '--count', `${baseSha}..${s.head}`]).trim() };
    };
    const got = { committed: deliver('committed', true), left: deliver('left', false) }, one = { files: ['src/change.ts'], commits: '1' };
    ctx.recorder.event('run-records', got);
    return eq(got, { committed: one, left: one }) ? { ok: true } : { ok: false, reason: 'the records of a run went out with the change', diff: JSON.stringify(got) };
  },
}];
