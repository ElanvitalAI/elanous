// 12-31: goals whose 90 minutes ran out handed their commits over; HQ made a pull request of them, it was merged or made ready before the goal's own checks ran,
// and the goal went out again as if nothing was there. Real: harvest, placement, the reader of closed pull requests, the pass, the check's script in bash and git.
// Made up: GitHub's answers, the server's answers, the checks' results and `bun` in the script.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clockCheckScript } from '../../../kit/fleet-conductor/clock-goal-check.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, nodePlace, nodePregate, nodeRoute, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { closedAhead } from '../../../kit/fleet-conductor/light-repair.js';
import { openPieces } from '../../../kit/fleet-conductor/split-harvest.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const HEAD = 'a'.repeat(40), PR = 64520, BRANCH = 'capsule/clock', ID = 'CLOCK', START = Date.parse('2026-12-31T09:00:00.000Z');
const base = simCellContract(ID), row = base.core[0]!;
const contract: GoalContract = { ...base, core: [{ ...row, id: 'C1', claim: 'the list is read once' }, { ...row, id: 'C2', claim: 'the list says its age', proof: { kind: 'sim', ref: 'fleet/CLOCK-AGE', status: 'new' } }] };
type View = { state: string; head: string; branch: string; isDraft: boolean };
type Checked = { head: string; tests: boolean; scene: boolean; infra?: boolean; red?: string[]; unread?: string[] };

function world(root: string, view: View, checked: Checked, more: Partial<Ledger['goals']> = {}, mine: Partial<GoalRow> = {}) {
  mkdirSync(root, { recursive: true });
  let now = START; const seen = { launched: [] as string[], checks: [] as { merged?: true; scenes: readonly string[] }[], board: [] as string[] };
  const goal = (id: string, x: Partial<GoalRow>): GoalRow => ({ id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P1', route: 'goal', done: '', why: '', status: 'verified', attempts: 0,
    at: new Date(START - 3_600_000).toISOString(), triedHosts: [], goal: `Implement ${id}.`, contract, ...x });
  writeFileSync(join(root, 'ledger.json'), JSON.stringify({ goals: { [ID]: goal(ID, { status: 'placed', batch: 'b', host: 'one', ...mine }), ...more },
    batches: { b: { id: 'b', host: 'one', goals: [ID], at: new Date(START - 3_600_000).toISOString(), state: 'placed', account: null } }, pregates: {} }));
  const ports = { hosts: () => ['one'], preemptible: () => false, prView: () => view, mail: () => true, prComment: () => true, prReady: () => true, crossStatus: () => new Map([[ID, 'yellow']]), boards: () => ['sim'],
    boardList: () => [{ id: ID, status: 'yellow', priority: 'P1', title: ID, doneCriterion: 'done', contract }], boardSet: (_c: string, _v: string, text: string) => { seen.board.push(text); return true; },
    readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: ID, state: 'timeout', summary: `CHILD_CLOCK_CONTINUE pr=${PR} head=${HEAD} branch=${BRANCH}` }] }),
    pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), pregateStart: () => ({ ok: true, detail: 'started' }), pregatePoll: () => ({ rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: HEAD }) }),
    clockCheckStart: (x: { merged?: true; plan: { scenes: readonly string[] } }) => { seen.checks.push({ ...(x.merged ? { merged: true } : {}), scenes: x.plan.scenes }); return { ok: true, detail: 'started' }; }, clockCheckPoll: () => checked,
    accountPin: () => ({ account: null, why: 'scene' }), launch: (x: { goals?: { id: string }[] }) => { seen.launched.push(...(x.goals ?? []).map(g => g.id)); return { ok: true, detail: 'started' }; } } as unknown as ConductorPorts;
  const deps = (): ConductorDeps => ({ dir: root, now: new Date(now), policy: loadFleetConductorPolicy(), ports, runId: 'sim' });
  return { seen, me: () => readLedger(deps()).goals[ID]!, all: () => readLedger(deps()).goals, wait: (min: number) => { now += min * 60_000; },
    harvest: () => nodeHarvest(deps()), pregate: () => nodePregate(deps()), pass: () => nodePass(deps()), route: () => nodeRoute(deps()),
    set: (x: Partial<GoalRow>) => { const l = readLedger(deps()); Object.assign(l.goals[ID]!, x); writeFileSync(join(root, 'ledger.json'), JSON.stringify(l)); },
    /** One round of placement; GitHub's list of open pull requests does not have the number any more unless `open`. */
    place: (open: boolean) => { const d = deps(); return nodePlace({ ...d, closedPrs: closedAhead(d, readLedger(d), pr => open && pr === PR ? { state: 'OPEN', head: HEAD, isDraft: false } : null) }); },
    events: () => readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; pr?: number }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-OPEN-PULL-REQUEST-KEEPS-ITS-GOAL',
  title: 'A goal whose clock ran out is not sent again while its pull request is open; merged, only its checks are measured',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name), ok: Checked = { head: HEAD, tests: true, scene: true, red: [], unread: [] };
    const open: View = { state: 'OPEN', head: HEAD, branch: BRANCH, isDraft: false };
    try {
      // 1. Made ready before the goal's own checks ran: the number stays. Somebody sends the goal again: it waits and says for what. The check of the pull request goes on.
      const view = { ...open }, a = world(root('open'), view, { head: HEAD, tests: true, scene: false, red: ['fleet/CLOCK-AGE'], unread: [] }); a.harvest();
      assert.deepEqual([a.me().status, a.me().openedPr], ['card', { pr: PR, head: HEAD, branch: BRANCH }]);
      a.set({ status: 'verified' }); a.wait(30); a.place(true);
      assert.deepEqual(a.seen.launched, []); assert.match(a.me().wait?.why ?? '', new RegExp(`#${PR} is open`)); assert.equal(a.me().status, 'verified');
      // GitHub's list was old and the pull request is open after all: nothing changes.
      a.wait(30); a.place(false); assert.deepEqual([a.me().status, a.seen.launched, !!a.me().openedPr], ['verified', [], true]);
      // A card of a class that is tried again stays one too; without the number the same card is written anew.
      const again = { status: 'carded' as const, summary: 'HTTP 401 Unauthorized', cls: 'unclassified', attempts: 0 };
      a.set(again); a.route(); assert.equal(a.me().status, 'carded');
      const free = world(root('no-number'), view, ok); free.set({ ...again, batch: undefined }); free.route(); assert.equal(free.me().status, 'routed', 'the card is one that is tried again');
      // Merged: the checks run on main, no body starts, and only the condition that is red there is left.
      a.set({ status: 'verified' }); view.state = 'MERGED'; a.wait(30); a.place(false); assert.equal(a.me().status, 'outer-check');
      await a.pass(); assert.deepEqual(a.seen.checks, [{ merged: true, scenes: ['fleet/CLOCK', 'fleet/CLOCK-AGE'] }]);
      await a.pass(); const end = a.me(), left = openPieces(end.rest!, contract, new Map());
      assert.deepEqual([end.status, end.pr, end.openedPr, end.clockHead, left!.open.map(p => p.claim)], ['done', PR, undefined, undefined, ['the list says its age']]);
      assert.match(end.rest!, /not-done: fleet\/CLOCK-AGE is red on main/u); a.wait(30); a.place(false); assert.deepEqual(a.seen.launched, []);
      ctx.recorder.event('kept-pr.merged-later', { rest: end.rest, checks: a.seen.checks });

      // 2. Merged at once, and main proves all of it: done, with the line on the board, and nothing left.
      const b = world(root('at-once'), { ...open, state: 'MERGED' }, ok); b.harvest(); b.pregate(); await b.pass(); await b.pass();
      assert.deepEqual([b.me().status, b.me().rest, b.seen.checks.length, b.seen.board.length, b.seen.launched], ['done', undefined, 1, 1, []]); assert.match(b.me().why, /passed on main/u);

      // 3. Closed without merging: the goal is free, the number stays as history.
      const closing = { ...open }, c = world(root('closed'), closing, ok); c.harvest(); c.set({ status: 'verified' }); closing.state = 'CLOSED'; c.wait(30); c.place(false);
      assert.deepEqual([c.me().openedPr, c.me().pastPrs, c.seen.checks], [undefined, [PR], []]); assert.doesNotMatch(c.me().wait?.why ?? '', /is open/u); assert.ok(c.events().some(e => e.kind === 'kept-pr-closed'));

      // 4. A number that is not this goal's: another branch, or another goal has it. It is not taken, and its merge measures nothing here.
      const other = world(root('branch'), { ...open, branch: 'capsule/another' }, ok); other.harvest(); assert.equal(other.me().openedPr, undefined);
      const taken = world(root('taken'), open, ok, { FIRST: { id: 'FIRST', title: 'FIRST', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P1', route: 'goal', done: '', why: '', status: 'done', attempts: 0, at: new Date(START).toISOString(), triedHosts: [], pr: PR } });
      taken.harvest(); assert.equal(taken.me().openedPr, undefined); assert.ok(taken.events().some(e => e.kind === 'kept-pr-refused' && e.pr === PR));
      const foreign = world(root('foreign-merged'), { ...open, state: 'MERGED', branch: 'capsule/another' }, ok); foreign.harvest(); await foreign.pass(); assert.deepEqual(foreign.seen.checks, []);

      // 5. The checks cannot be run at all: each condition is «not measured» and goes on as the rest. No repair of a pull request that is on main.
      const none = world(root('infra'), { ...open, state: 'MERGED' }, { head: HEAD, tests: false, scene: false, infra: true }); none.harvest();
      for (let i = 0; i < 12 && none.me().status === 'outer-check'; i++) await none.pass();
      assert.equal(none.me().status, 'done'); assert.equal(none.me().rest!.match(/not-measured/gu)!.length, 2); assert.deepEqual(Object.keys(none.all()), [ID]);

      // 6. The script, in bash and git: on main, every check to its end, each red one by name.
      const at = root('script'), src = join(at, 'src'), bin = join(at, 'bin'), git = (...x: string[]) => execFileSync('git', ['-C', src, ...x], { encoding: 'utf8', stdio: 'pipe' }).trim(); mkdirSync(join(src, 'node_modules'), { recursive: true }); mkdirSync(bin);
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Simulation'); git('config', 'user.email', 'sim@example.invalid'); writeFileSync(join(src, 'on-main.txt'), 'yes\n'); git('add', 'on-main.txt'); git('commit', '-qm', 'main'); git('remote', 'add', 'origin', src);
      writeFileSync(join(bin, 'bun'), '#!/bin/bash\n[ -f on-main.txt ] || exit 9\nif [ "$1" = test ]; then echo " 3 pass"; exit 0; fi\ncase "$4" in *GOOD) exit 0;; *TOOL) exit 69;; *) exit 1;; esac\n'); chmodSync(join(bin, 'bun'), 0o755);
      const script = clockCheckScript({ pr: PR, head: HEAD, merged: true, plan: { tests: ['src/a.test.ts'], scenes: ['fleet/BAD', 'fleet/GOOD', 'fleet/TOOL', 'fleet/WORSE'] }, src: `'${src}'`, pathEnv: `export PATH='${bin}':"$PATH"`, quote: s => `'${s}'` });
      const said = JSON.parse(execFileSync('bash', ['-s'], { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim().split('\n').at(-1)!) as unknown;
      assert.deepEqual(said, { head: HEAD, tests: true, scene: false, red: ['fleet/BAD', 'fleet/WORSE'], unread: ['fleet/TOOL'] });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'a goal with an open or merged pull request goes out again', diff: (error instanceof Error ? error.message : String(error)).slice(0, 1500) }; }
  },
}];
