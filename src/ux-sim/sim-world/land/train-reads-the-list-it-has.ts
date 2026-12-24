// TRAIN-READS-THE-LIST-IT-HAS. S: the train reads the list of all open PRs at each intake and each look. C: on 12-24 the list had 1,236 rows, one refresh took 44 to
// 80 s, and each pushed repair sets the list aside: the intake took 155 s and a look up to 92 s. Q: what may an older list cost? A: a PR is taken later, and nothing else.
// Real: the list files and their reader, the local heads, the resolve, the train, the hold file, the merge lock. Given: a program that is refreshing the list and does not
// finish, the check, and the merge command (it refuses a PR that GitHub has closed).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLandTickSnapshot, resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { lastOpenPrSnapshotFile, readOpenPrSnapshotFile, snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { setHold } from '../../../land-graph/land-graph.js';
import { greenGitHub } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const DOC = 50504, TEST = 50505, ROWS = 1_236;

/** The list as it stood `ageSec` ago, set aside by a pushed repair, while another program is refreshing it. */
async function listed(root: string, ageSec: number) {
  mkdirSync(root, { recursive: true });
  const w = await world(root), { stateRoot, repo } = w.paths, target = { slug: null, root: repo }, t = { slug: null, cwd: repo }, path = snapshotPath(stateRoot, t), gone = new Set<number>();
  const row = (number: number, head: string) => ({ number, headRefOid: head, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `Sim #${number}`, author: { login: 'sim' }, files: [{ path: 'docs/notes/one.md' }], body: 'x'.repeat(2_000) });
  const prs = [...w.heads].map(([n, h]) => row(n, h)); while (prs.length < ROWS) prs.push(row(60_000 + prs.length, w.main()));
  execFileSync('git', ['update-ref', '--stdin'], { cwd: repo, input: prs.slice(w.heads.size).map(p => `create refs/pull/${p.number}/head ${p.headRefOid}\n`).join('') });
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now() - ageSec * 1000, prs, by: 1 })); renameSync(path, `${path}.dropped`);
  writeFileSync(`${path}.lock`, `${process.pid} ${Date.now()}`);
  Object.assign(w.deps, {
    listPrs: async (caller?: string, copyMaxAgeSec?: number) => readLandTickSnapshot(stateRoot, {}, target, { caller, copyMaxAgeSec }).prs,
    openSnapshot: (sec?: number) => sec === undefined ? readOpenPrSnapshotFile(stateRoot, t) : lastOpenPrSnapshotFile(stateRoot, t, sec * 1000),
    prNow: async (n: number, snapshot?: never) => resolveLandPrNow(n, { repo: target, stateRoot, ...(snapshot ? { snapshot } : {}) }),
  });
  const door = join(repo, 'op-direct-land-v2.sh'), closed = join(w.dir, 'closed'); writeFileSync(closed, '');
  writeFileSync(door, `if grep -qx "$1" ${closed}; then echo 'REFUSE state=CLOSED'; exit 4; fi\n${readFileSync(door, 'utf8')}`);
  const green = new Map(w.heads), receipt = w.deps.receipt; w.deps.receipt = (n, h) => green.get(n) === h ? receipt(n, h) : null; // the GREEN is for the head in the list
  return { ...w, close(pr: number) { gone.add(pr); writeFileSync(closed, [...gone].join('\n') + '\n'); } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-READS-THE-LIST-IT-HAS',
  title: 'The train takes the list of open pull requests it has; an older list costs time, never a wrong merge',
  async run(ctx) {
    const wait = liveGhGovernorPolicy()!.snapshot.waitForRefresherSec * 1000, both = `${DOC},${TEST}`, out: Record<string, unknown> = {};
    const go = async (name: string, ageSec: number, first: (w: Awaited<ReturnType<typeof listed>>) => void = () => {}) => {
      const w = await listed(join(ctx.universeRoot, name), ageSec); first(w); let at = Date.now();
      const seen = (await greenGitHub(w.paths, 10_000, w.deps).listPrs()).length, listMs = Date.now() - at; at = Date.now();
      const r = await serve(w, [DOC, TEST]);
      ctx.recorder.event('look', { name, seen, listMs, serveMs: Date.now() - at, merged: r.merged, left: r.left, took: w.took(), events: r.events.filter(e => /park|skip|drop|error|unread/.test(String(e.event))).slice(0, 8) });
      out[name] = { seen, waited: listMs >= wait, merged: r.merged }; return { w, r };
    };
    await go('old', 170);
    await go('closed', 170, w => w.close(DOC));                                             // GitHub closed it after the list was made
    const moved = await go('moved', 170, w => { w.push(DOC, 'another text\n'); });           // its author pushed: no GREEN for the new head
    await go('held', 170, w => setHold(w.paths.stateRoot, DOC, 'wait', 'OP'));               // a person has just put a hold on it
    assert.deepEqual(out, { old: { seen: ROWS, waited: false, merged: both }, closed: { seen: ROWS, waited: false, merged: `${TEST}` },
      moved: { seen: ROWS, waited: false, merged: `${TEST}` }, held: { seen: ROWS, waited: false, merged: `${TEST}` } });
    assert.ok(!moved.w.took().some(h => h && h !== moved.w.heads.get(TEST)), 'the older head is not merged');
    return { ok: true };
  },
}];
