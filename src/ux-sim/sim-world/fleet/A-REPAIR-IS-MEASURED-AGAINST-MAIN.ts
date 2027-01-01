// 12-31: 29 finished repairs were thrown away as «oversized-pr», because GitHub's file count goes on from the old base after a repair has merged main.
// Real: the git history, the shipped file reader, harvest, pull-request book and check node. Made up: the end of each body, the shared list and GitHub's count.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, runConductorNode, nodeHarvest, readLedger, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairFactsReader } from '../../../kit/fleet-conductor/light-repair.js';
import { nodePrBook } from '../../../kit/fleet-conductor/pr-book.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'A-REPAIR-IS-MEASURED-AGAINST-MAIN';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A finished repair that merged main is measured against main, not by the count of GitHub', async run(ctx) {
  try {
  const repo = join(ctx.universeRoot, 'repo'), dir = join(ctx.universeRoot, 'state', 'loop-agents', 'fleet-conductor');
  mkdirSync(repo, { recursive: true }); mkdirSync(dir, { recursive: true });
  const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const put = (name: string, n: number): void => { for (let i = 0; i < n; i++) writeFileSync(join(repo, `${name}-${i}`), `${name}\n`); git('add', '.'); git('commit', '-qm', name); };
  const policy = loadFleetConductorPolicy(), cap = policy.foreignPr.fileCap;
  git('init', '-q', '-b', 'main'); put('base', 1);
  const base = git('rev-parse', 'HEAD'); put('main', cap * 2); const main = git('rev-parse', 'HEAD');
  // Each repair starts from the old base, merges main and changes this many files itself.
  const real: Record<number, number> = { 41: 3, 42: cap + 1, 43: 3, 44: 4, 45: cap + 1, 46: 5, 47: 2 }, heads: Record<number, string> = {}, froms: Record<number, string> = {};
  for (const [pr, n] of Object.entries(real)) {
    git('checkout', '-q', '-b', `pr-${pr}`, base); put(`work-${pr}`, n); froms[+pr] = git('rev-parse', 'HEAD');
    git('merge', '-q', '--no-edit', main); heads[+pr] = git('rev-parse', 'HEAD');
  }
  git('checkout', '-q', 'main'); git('remote', 'add', 'origin', repo);
  assert.equal(git('diff', '--name-only', `${base}..${heads[41]}`).split('\n').length, 3 + cap * 2, 'seen from the old base it is a big change');
  const at = new Date().toISOString(), listed = 5000, id = (pr: number): string => `LAND-REPAIR-${pr}`;
  const goals: Ledger['goals'] = {}, batches: Ledger['batches'] = {}, pregates: Ledger['pregates'] = {};
  const add = (pr: number, over: Partial<Ledger['goals'][string]>, state: 'placed' | 'harvested'): void => {
    goals[id(pr)] = { id: id(pr), kind: 'pr-red', title: 'repair', version: 'sim', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: `b${pr}`, host: `h${pr}`, attempts: 0, at, triedHosts: [], goal: 'repair it', ...over };
    batches[`b${pr}`] = { id: `b${pr}`, at, host: `h${pr}`, executionPath: 'mission', state, goals: [id(pr)], account: null, repairHeads: { [id(pr)]: froms[pr]! } };
  };
  for (const pr of [41, 42, 43]) add(pr, {}, 'placed');
  // Thrown away before this repair was installed: 44 was within the cap, 45 was not, 46 was judged red at this head since, 47 has begun again.
  const summary = (pr: number): string => `oversized-pr: #${pr} changes ${listed} files (cap ${cap}) · pushed`;
  for (const pr of [44, 45, 46]) add(pr, { status: 'verified', attempts: policy.placement.retryMax, summary: summary(pr), failureHistory: [summary(pr)], why: 'retry on another server' }, 'harvested');
  add(47, { summary: summary(47) }, 'placed');
  pregates['44'] = { pr: 44, head: froms[44]!, state: 'red', repairCell: id(44), cell: null, world: null, version: 'sim', tried: [], requeues: 0, at };
  pregates['46'] = { ...pregates['44'], pr: 46, head: heads[46]!, repairCell: id(46) };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates, recentOutcomes: [{ id: id(44), ok: false, shape: 'oversized-pr', at }, { id: 'OTHER', ok: false, shape: 'oversized-pr', at }] }));
  const facts = repairFactsReader(policy, repo);
  let asked = 0;
  const view = (pr: number) => ({ state: 'OPEN', isDraft: true, head: heads[pr]!, branch: `pr-${pr}`, base: 'main', changedFiles: listed, isCrossRepository: false, title: 'repair', body: '' });
  const ports = {
    hosts: () => Object.values(batches).map(b => b.host), pregateStart: () => ({ ok: false, detail: 'no check server here' }), prView: view, alertOversize: () => true,
    readMission: (host: string) => { const pr = Number(host.slice(1)); return pr === 47 ? null : { status: 'done', summary: `CHILD_RESULT ${id(pr)} pr=${pr} head=${heads[pr]}` }; },
    // 43 is gone from the remote: its change cannot be measured.
    repairFacts: (t: { pr: number; branch: string; head: string }) => { asked++; return t.pr === 43 ? facts({ ...t, branch: 'no-such-branch' }) : facts(t); },
    proposalSnapshot: () => Object.keys(real).map(Number).map(pr => ({ number: pr, state: 'OPEN', title: 'repair', headRefName: `pr-${pr}`, baseRefName: 'main', headRefOid: heads[pr]!, isCrossRepository: false, isDraft: true, changedFiles: listed, createdAt: '2026-01-01T00:00:00Z', body: '' })),
  } as unknown as ConductorDeps['ports'];
  const d: ConductorDeps = { dir, now: new Date(), policy, runId: 'sim', ports };
  const goal = (pr: number) => readLedger(d).goals[id(pr)]!;

  nodeHarvest(d);
  assert.equal(goal(41).status, 'done', goal(41).summary); assert.equal(readLedger(d).pregates['41']?.state, 'queued');
  assert.equal(goal(42).status, 'autopsy'); assert.equal(readLedger(d).batches.b42?.outcomes?.[0]?.failureClass, 'oversized-pr');
  assert.match(goal(42).summary!, new RegExp(`^oversized-pr: #42 changes ${cap + 1} files`));
  assert.equal(goal(43).status, 'autopsy'); assert.equal(readLedger(d).batches.b43?.outcomes?.[0]?.failureClass, 'unmeasured-pr');
  assert.match(goal(43).summary!, /^unmeasured-pr: #43 could not be compared with main/);
  assert.equal(readLedger(d).pregates['42'], undefined); assert.equal(readLedger(d).pregates['43'], undefined);

  // The next round of the pull-request book: the repair thrown away goes to its check, without a new body.
  await nodePrBook(d);
  const freed = goal(44), gate = readLedger(d).pregates['44']!;
  assert.equal(freed.status, 'autopsy'); assert.deepEqual(freed.repairCheck, { pr: 44, head: heads[44] });
  assert.equal(gate.state, 'queued'); assert.equal(gate.head, heads[44]);
  assert.deepEqual(freed.failureHistory, []); assert.ok(freed.attempts < policy.placement.retryMax);
  assert.deepEqual(readLedger(d).recentOutcomes?.filter(o => o.shape === 'oversized-pr').map(o => o.id).sort(), [id(42), 'OTHER']);
  assert.equal(goal(45).status, 'verified', 'really too big: refused as before'); assert.equal(goal(45).repairCheck, undefined);
  assert.equal(goal(46).status, 'verified', 'its head was judged: the repair of that red goes on'); assert.equal(goal(46).repairCheck, undefined);
  assert.equal(goal(47).status, 'placed', 'a body at work is left alone');
  assert.equal(goal(43).repairCheck, undefined, 'what cannot be measured stays refused');
  // Judged once: the next round asks only for what could not be read.
  const before = asked; await nodePrBook({ ...d, now: new Date(d.now.getTime() + 60_000) }); assert.equal(asked - before, 1);

  // The fleet's own proposal is closed for its size only by the measured count.
  const closed: number[] = [], proposal = (pr: number) => ({ state: 'OPEN', number: pr, title: `Fleet proposal for #${pr}`, isDraft: true, isCrossRepository: false, body: '', base: 'main', baseRefName: 'main', branch: `pr-${pr}`,
    headRefName: policy.foreignPr.proposalBranch.replace('{pr}', String(pr)).replace('{head}', froms[pr]!.slice(0, 12)), head: heads[pr]!, headRefOid: heads[pr]!, changedFiles: listed, createdAt: at });
  await nodePrBook({ ...d, ports: { ...ports, proposalSnapshot: () => [41, 42, 43].map(proposal), prView: (pr: number) => ({ ...proposal(pr), branch: proposal(pr).headRefName }),
    repairFacts: (t: { pr: number; head: string; branch: string }) => t.pr === 43 ? null : facts({ ...t, branch: `pr-${t.pr}` }), closeProposal: (pr: number) => { closed.push(pr); return true; } } as unknown as ConductorDeps['ports'] });
  assert.deepEqual(closed, [42], 'neither the small one nor the one nobody could measure');

  // The check alone decides; its green ends the repair.
  await runConductorNode('autopsy', d);
  assert.deepEqual(goal(44).repairCheck, { pr: 44, head: heads[44] }); assert.equal(goal(44).status, 'autopsy');
  const path = join(dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8'));
  l.pregates['44'].state = 'pass'; writeFileSync(path, JSON.stringify(l));
  await runConductorNode('pregate', d);
  assert.equal(goal(44).status, 'done', goal(44).why); assert.match(goal(44).why, /check green/);
  return { ok: true };
  } catch (error) { return simWorldFailure(String((error as Error)?.stack ?? error).replace(/\s+/g, ' ').slice(0, 600)); }
} }];
