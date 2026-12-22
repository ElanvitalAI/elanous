// FLEET-CANDIDATES-TRUTH (12-22 14:19: the HQ service lost `gh`; four goals waited to ship and three had spent two of three tries on it.
// Three of those four branches had no commit at all: the capsules had answered «needs-decompose»). The real harvest and autopsy nodes,
// the real ship door, real git. Stand-ins: the ssh hop runs git here, `gh` is a function, mail is a list.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { liveShipToHq, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, prViewOf, readLedger, takesSlot, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';

const dirs: string[] = [];
afterEach(() => { for (const x of dirs.splice(0)) rmSync(x, { recursive: true, force: true }); });
const NOW = Date.parse('2026-12-22T05:19:41Z');
const id = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...id } }).trim();
const NO_GH = 'Error: Executable not found in $PATH: "gh"';

function world(summary: string, work: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'ship-fault-')); dirs.push(root);
  const origin = join(root, 'origin.git'), pad = join(root, 'pad/fleet-repo'), hq = join(root, 'hq'), dir = join(root, 'conductor'), ssh = join(root, 'ssh');
  for (const x of [origin, pad, dir]) mkdirSync(x, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main'); git(pad, 'init', '-q', '-b', 'main');
  git(pad, 'commit', '-q', '--allow-empty', '-m', 'base'); git(pad, 'remote', 'add', 'origin', origin); git(pad, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, hq);
  git(pad, 'checkout', '-q', '-b', 'fleet/cell');
  if (work) { writeFileSync(join(pad, 'a.ts'), 'export {};\n'); git(pad, 'add', '-A'); git(pad, 'commit', '-q', '-m', 'work'); }
  // main moved on after the capsule was cut, and HQ's own tracking ref has not seen it
  git(pad, 'checkout', '-q', 'main'); git(pad, 'commit', '-q', '--allow-empty', '-m', 'later'); git(pad, 'push', '-q', 'origin', 'main');
  writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd ${join(root, 'pad')} && eval "$1"\n`); chmodSync(ssh, 0o755);
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, placement: { ...shipped.placement, remoteRepo: '~/fleet-repo' }, ship: { ...shipped.ship, gitSsh: ssh, labels: [] } };
  const goal = { id: 'CELL', version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'CELL', done: 'works', route: 'goal', why: '', status: 'ship',
    attempts: 0, at: new Date(NOW).toISOString(), triedHosts: ['pad'], goal: 'CELL — implement', brain: 'template', host: 'pad', summary, ship: { host: 'pad', branch: 'fleet/cell', tries: 0 } } as unknown as GoalRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches: {}, pregates: {} }));
  const mails: string[][] = [], state = { gh: NO_GH as string | null, calls: 0 };
  const gh = ((args: string[]) => { state.calls++;
    if (state.gh) return { ok: false, stdout: Buffer.from(''), stderr: Buffer.from(state.gh) };
    return { ok: true, stdout: Buffer.from(args[1] === 'list' ? '[]' : 'https://github.com/acme/repo/pull/77'), stderr: Buffer.from('') };
  }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  const ports = { boards: () => ['0.4.24'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null, hosts: () => ['pad'],
    accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: '' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: '' }), pregatePoll: () => null,
    prView: () => null, prReady: () => true, mail: (...a: string[]) => { if (mails.some(m => m[0] === a[0])) return false; mails.push(a); return true; },
    shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => liveShipToHq(input, policy, hq, gh) } as unknown as ConductorPorts;
  const d = (tick: number): ConductorDeps => ({ now: new Date(NOW + tick * 600_000), dir, runId: 'sim', policy, ports });
  const seed = (goal: Partial<GoalRow>) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: { ...readLedger(d(0)).goals.CELL!, ship: undefined, ...goal } }, pregates: {},
    batches: { B: { id: 'B', host: 'pad', goals: ['CELL'], at: new Date(NOW - 1_800_000).toISOString(), state: 'placed', executionPath: 'mission', missionDoor: 'native', missionId: 'M', missionVerifiedAt: new Date(NOW).toISOString() } } }));
  return { state, mails, policy, checkout: pad, ports, seed, batch: () => readLedger(d(0)).batches.B!, tick: (n: number) => nodeHarvest(d(n)), autopsy: (n: number) => nodeAutopsy(d(n)), goal: () => readLedger(d(0)).goals.CELL!,
    events: (kind: string) => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === kind),
    onOrigin: () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/fleet') };
}
const DONE = 'work done\nCHILD_RESULT CELL pr=none head=abc\nCAPSULE_SHIP CELL branch=fleet/cell head=abc';
const SPLIT = 'spans several areas\nCHILD_RESULT CELL pr=none head=abc needs-decompose several areas\nCAPSULE_SHIP CELL branch=fleet/cell head=abc';

test('C1 · HQ without gh spends no try, tells one owner, and the goal ships by itself when gh is back', () => {
  const w = world(DONE, true), ticks = w.policy.ship.retryMax + 2;
  for (let n = 0; n < ticks; n++) w.tick(n);
  expect(w.goal()).toMatchObject({ status: 'ship', ship: { tries: 0, branch: 'fleet/cell' } });
  expect(w.goal().ship!.why).toContain('gh pr list');
  expect(w.events('hq-ship-held')).toHaveLength(ticks);
  expect(w.events('hq-ship-failed')).toHaveLength(0);
  expect(w.mails).toHaveLength(1);   // one an hour, however many goals and ticks
  expect(w.mails[0]![2]).toBe('GUARDIAN');
  w.state.gh = null;
  w.tick(ticks);
  expect(w.goal()).toMatchObject({ pr: 77, ship: { pr: 77 } });
}, 60_000);

test('C2 · a branch without a commit of its own is never pushed: the capsule answer decides, once', () => {
  const w = world(SPLIT, false);
  w.state.gh = null;
  w.tick(0);
  expect(w.goal().status).toBe('autopsy');
  expect(w.onOrigin()).toBe('');
  expect(w.state.calls).toBe(0);
  w.autopsy(0);
  expect(w.goal().cls).toBe('child-needs-decompose');
  expect(w.goal().status).not.toBe('ship');
  for (let n = 1; n < 4; n++) { w.tick(n); w.autopsy(n); }
  expect(w.events('hq-ship-empty')).toHaveLength(1);
}, 60_000);

test('E1 · a failure of the PR itself still counts and ends in a card', () => {
  const w = world(DONE, true);
  w.state.gh = 'GraphQL: Head sha can not be blank';
  for (let n = 0; n < w.policy.ship.retryMax; n++) w.tick(n);
  expect(w.events('hq-ship-failed')).toHaveLength(w.policy.ship.retryMax);
  expect(['card', 'carded']).toContain(w.goal().status);
  expect(w.goal().cls).toBe('hq-ship');
}, 60_000);

test('E2 · «command not found» from the capsule host is that host, not HQ', () => {
  const w = world(DONE, true);
  w.policy.ship.gitSsh = 'sh -c "echo git-upload-pack: command not found >&2; exit 127"';
  w.tick(0);
  expect(w.goal().ship).toMatchObject({ tries: 1 });
  expect(w.events('hq-ship-held')).toHaveLength(0);
}, 60_000);

const HEAD = 'c'.repeat(40);
const REPLY = `- \`bun scripts/ci-isolation-hardcode-gate.ts\`: PASS\n\nCHILD_RESULT CELL pr=77 head=${HEAD} expect=green`;
/** A finished mission that names PR #77. GitHub is read through the same `gh` state as the ship door. */
function mission(goal: Partial<GoalRow> = {}) {
  const w = world(DONE, false);
  w.seed({ status: 'placed', batch: 'B', ...goal });
  let fault: string | null = null;
  Object.assign(w.ports, { readMission: () => ({ status: 'done', summary: REPLY }), prViewFault: () => fault,
    prView: () => { fault = w.state.gh; return fault ? null : { state: 'OPEN', isDraft: true, head: HEAD, labels: [] }; } });
  return w;
}

test('C3 · a finished mission keeps its PR while HQ cannot read GitHub, and is harvested once it can', () => {
  const w = mission();
  for (let n = 0; n < 4; n++) w.tick(n);
  expect(w.batch().state).toBe('placed');
  expect(w.goal()).toMatchObject({ status: 'placed', attempts: 0 });
  expect(w.events('mission-harvest-held')).toHaveLength(4);
  expect(w.mails).toHaveLength(1);
  w.state.gh = null;
  w.tick(4);
  expect(w.goal()).toMatchObject({ status: 'done', pr: 77 });
}, 60_000);

const LIMIT = '[gh-governor] SKIPPED pr view · GitHub cooldown until 11:04:47Z (gh: API rate limit exceeded)';
test('C7 · a rate limit or a broken connection is «not read», never «no PR»', () => {
  for (const why of [LIMIT, 'dial tcp: i/o timeout', 'HTTP 502: Bad Gateway']) {
    const w = mission(); w.state.gh = why;
    w.tick(0); w.tick(1);
    expect(w.goal()).toMatchObject({ status: 'placed', attempts: 0 });
    expect(w.batch()).toMatchObject({ state: 'placed', unread: { times: 2, why } });
    expect(w.events('mission-harvest-held')).toHaveLength(2);
    expect(takesSlot(w.batch())).toBe(false);   // its host is free for the next goal
    expect(w.mails).toHaveLength(0);
    w.state.gh = null; w.tick(2);
    expect(w.goal()).toMatchObject({ status: 'done', pr: 77 });
    expect(w.batch().unread).toBeUndefined();
  }
}, 60_000);

test('C8 · a PR that is not there is judged at once, and one unread for two hours is named and judged', () => {
  const gone = mission(); gone.state.gh = 'GraphQL: Could not resolve to a PullRequest with the number of 77.';
  gone.tick(0);
  expect(gone.batch().state).toBe('harvested');
  expect(gone.goal()).not.toMatchObject({ status: 'placed' });
  const w = mission(); w.state.gh = LIMIT;
  let n = 0;
  for (; n < 200 && w.batch().state === 'placed'; n++) w.tick(n);
  expect(w.mails.filter(m => JSON.stringify(m).includes('CELL finished with PR #77'))).toHaveLength(1);
  expect(w.events('mission-harvest-unread')).toHaveLength(1);
  w.state.gh = null; w.tick(n);
  expect(w.goal()).toMatchObject({ status: 'done', pr: 77 });
}, 60_000);

test('C9 · a failure without a word, and an answer that does not read, hold the goal too', () => {
  // the live port reads gh's own output with prViewOf: cut off, not JSON at all, JSON without the fields
  for (const [answer, fault] of [['', ''], ['{"state":"OPEN","isDraft":tr', null], ['<html>Unicorn!</html>', null], ['{"message":"Server Error"}', null], ['', undefined]] as const) {
    const w = mission();
    Object.assign(w.ports, { prView: () => prViewOf(answer), prViewFault: fault === undefined ? undefined : () => fault });
    w.tick(0); w.tick(1);
    expect(w.goal()).toMatchObject({ status: 'placed', attempts: 0 });
    expect(w.batch()).toMatchObject({ state: 'placed', unread: { times: 2 } });
  }
}, 60_000);

test('C10 · a PR read once this tick is judged on that answer, though the next read is refused', () => {
  const w = mission(); w.state.gh = null;
  const view = w.ports.prView!;
  let reads = 0;
  w.ports.prView = ((pr: number) => { if (reads++) w.state.gh = LIMIT; return view(pr); }) as typeof w.ports.prView;
  w.tick(0);
  expect(w.goal()).toMatchObject({ status: 'done', pr: 77 });
}, 60_000);

test('C11 · a notice that could not be sent keeps the goal until the owner is told', () => {
  const w = mission(); w.state.gh = LIMIT;
  const mail = w.ports.mail;
  w.ports.mail = () => false;
  for (let n = 0; n < 16; n++) w.tick(n);
  expect(w.batch().state).toBe('placed');
  expect(w.goal().status).toBe('placed');
  w.ports.mail = mail;
  w.tick(16);
  expect(w.mails.filter(m => JSON.stringify(m).includes('CELL finished with PR #77'))).toHaveLength(1);
  expect(w.batch().state).toBe('harvested');
}, 60_000);

/** The relay's own words for a mission whose shipment HQ refused, as they stood in the ledger on 12-22 20:07. */
const refused = (branch: string, at = '') => `Error: HQ shipment refused for mission a85c9ba6 after 3 attempt(s); branch ${branch} kept on pad${at}: ${Array(3).fill(`shipment-worker-failed (gh pr list: retry after cooldown · alternatives: ${'x'.repeat(200)})`).join(' · ')}`;
function refusedMission(branch: string, at?: (w: ReturnType<typeof world>) => string) {
  const w = world(DONE, true);
  w.seed({ status: 'placed', batch: 'B' });
  Object.assign(w.ports, { readMission: () => ({ status: 'failed', summary: refused(branch, at?.(w)) }) });
  return w;
}

test('C12 · a mission whose shipment HQ refused is shipped by the conductor from the branch it kept, once GitHub answers', () => {
  for (const at of [undefined, (w: ReturnType<typeof world>) => ` in ${w.checkout}`]) {
    const w = refusedMission('fleet/cell', at);
    if (at) w.policy.placement.remoteRepo = '~/not-here';   // the branch is in the checkout the mission names
    w.state.gh = '[gh-governor] SKIPPED pr list · GitHub cooldown until 11:04:47Z';
    for (let n = 0; n < 6; n++) w.tick(n);
    expect(w.goal()).toMatchObject({ status: 'ship', attempts: 0, ship: { branch: 'fleet/cell', tries: 0 } });
    w.state.gh = null;
    w.tick(6);
    expect(w.goal()).toMatchObject({ pr: 77, attempts: 0 });
    expect(w.onOrigin()).toBe('fleet/cell');
  }
}, 60_000);

test('E4 · a refused shipment whose branch is not on the host is still tried a few times and carded; an unsafe name is never fetched', () => {
  const w = refusedMission('fleet/gone'); w.state.gh = null;
  for (let n = 0; n < w.policy.ship.retryMax + 1; n++) w.tick(n);
  expect(w.goal().cls).toBe('hq-ship');
  const bad = refusedMission('../../x'); bad.state.gh = null;
  bad.tick(0);
  expect(bad.goal().ship).toBeUndefined();
  expect(bad.goal().status).toBe('autopsy');
}, 60_000);

test('C4 · a goal already charged for such a PR takes it back when GitHub answers; a PR that moved on stays charged', () => {
  for (const [head, want] of [[HEAD, { status: 'done', pr: 77 }], ['d'.repeat(40), { status: 'failed' }]] as const) {
    const w = mission({ status: 'failed', attempts: 1, batch: undefined, summary: `mission PR/head could not be verified: ${REPLY.replace(HEAD, head)}` });
    w.tick(0);
    expect(w.goal()).toMatchObject({ status: 'failed' });
    w.state.gh = null;
    w.tick(1);
    expect(w.goal()).toMatchObject(want);
  }
}, 60_000);

test('C5 · a PR that ended or moved on is read once, not on every harvest; one GitHub does not show is asked again', () => {
  const read = (view: () => unknown) => {
    const w = mission({ status: 'carded', attempts: 1, batch: undefined, summary: `mission PR/head could not be verified: ${REPLY}` });
    let reads = 0;
    w.ports.prView = (() => { reads++; return view(); }) as typeof w.ports.prView;
    w.tick(0);   // the first harvest reads it
    reads = 0;
    for (let n = 1; n < 5; n++) w.tick(n);
    return { reads, goal: w.goal() };
  };
  const seen = { isDraft: false, labels: [] };
  expect(read(() => ({ ...seen, state: 'MERGED', head: HEAD }))).toMatchObject({ reads: 0, goal: { status: 'carded' } });
  expect(read(() => ({ ...seen, state: 'OPEN', head: 'd'.repeat(40) }))).toMatchObject({ reads: 0, goal: { status: 'carded' } });
  let answers = 0;
  expect(read(() => (++answers < 4 ? null : { ...seen, state: 'OPEN', head: HEAD }))).toMatchObject({ goal: { status: 'done', pr: 77 } });
}, 60_000);

test('C6 · a later try that reports a new head of the same PR is asked again and taken back', () => {
  const at = (head: string) => ({ status: 'carded' as const, attempts: 1, batch: undefined, summary: `mission PR/head could not be verified: ${REPLY.replace(HEAD, head)}` });
  const w = mission(at('a'.repeat(40)));
  w.state.gh = null;
  w.tick(0);   // the PR stands at HEAD: the first try's report is settled
  expect(w.goal()).toMatchObject({ status: 'carded' });
  w.seed({ ...w.goal(), ...at(HEAD) });   // the next try pushed HEAD, and HQ could not read GitHub when it ended
  w.tick(1);
  expect(w.goal()).toMatchObject({ status: 'done', pr: 77 });
}, 60_000);

test('E3 · a PR that is not there, with GitHub answering, still fails the goal · a passed isolation gate is no isolation refusal', () => {
  const w = mission();
  w.state.gh = 'GraphQL: Could not resolve to a PullRequest with the number of 77.';
  w.tick(0);
  expect(w.goal().status).toBe('autopsy');
  w.autopsy(0);
  expect(w.goal().cls).not.toBe('isolation-refusal');
  expect(classifyEnvelope('refused: worktree isolation refused the write', w.policy).cls).toBe('isolation-refusal');
}, 60_000);
