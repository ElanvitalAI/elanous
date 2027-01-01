// CANARY-DOORS — 12-23: the train is about to land docs and tests by itself for a part of the PRs (system_share_pct 10, system_lands.named).
// Until now it only wrote down what it would have done. Each thing that can go wrong on the way to a real merge is one scene here.
// Real: the queue file and its loop, the train graph, the git merge of the cars, boarding, the re-read before the merge, the merge lock, the share and the named kinds from the
// ledger, the hold file, the review reader, git. Replaced: GitHub's answer about a PR, the check, and the land command (it writes down
// what it merged).
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { setHold, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { runLandTrain, type CheckResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { readNow, systemTakes, livePorts, loadLandTrainPolicyFile, resolveCars, systemLandings, trainPolicyReader, type LivePaths } from '../../../land-graph/train/live.js';
import { systemOwns } from '../../../land-graph/train/system-share.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { createLoopBreaker } from '../../../land-graph/no-spin/loop-breaker.js';
import { Command } from 'commander';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { NO_SPIN_POLICY_FILE, parseNoSpinPolicy } from '../../../land-graph/no-spin/policy.js';
import { fileQueueStore, serveQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import { mainRedStatePath } from '../../../kit/silence-sources/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Two tests; the PR that takes one away checks less (a lost line alone is no longer enough). */
export const CHECKS = "import { expect, test } from 'bun:test';\ntest('one', () => { expect(1).toBe(1); });\ntest('two', () => { expect(2).toBe(2); });\n";
const DOC = 50504, TEST = 50505, CODE = 50506, FEWER = 50507, HAND = 50510; // any share above 0 reaches every number; kinds and the count still decide
const PRS: Record<number, string> = { [DOC]: 'docs/notes/one.md', [TEST]: 'src/sim/two.test.ts', [CODE]: 'src/sim/three.ts', [FEWER]: 'src/sim/old.test.ts', [HAND]: 'docs/notes/four.md' };
const GREEN: CheckResult = { verdict: 'green', detail: 'ok' };
const NONE: CheckResult = { verdict: 'unmeasured', detail: 'tsc: no capable host', signature: 'tsc:no-capable-host' };
const MAIN_TYPES: CheckResult = { verdict: 'red', detail: 'tsc red', signature: JSON.stringify([['tsc', 1, ['TSC_ERR src/api.ts(3,1): error TS2322: broken on main']]]) };
const MAIN_TEST: CheckResult = { verdict: 'red', detail: 'ratchet red', signature: JSON.stringify([['ratchet', 1, ['RATCHET_TEST one']]]) };

export async function world(root: string, count = '100', more: Record<number, string> = {}) {
  const FILES = { ...PRS, ...more };
  const dir = mkdtempSync(join(root, 'canary-')), stateRoot = join(dir, 'state'), configRoot = join(dir, 'config'), repo = join(dir, 'repo');
  for (const d of [repo, join(configRoot, 'review-results'), join(stateRoot, 'land-graph', 'train-receipts')]) mkdirSync(d, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid'); // the train writes merge commits here
  mkdirSync(join(repo, 'src/sim'), { recursive: true }); writeFileSync(join(repo, FILES[FEWER]!), CHECKS); git('add', '.'); git('commit', '-qm', 'main');
  let main = git('rev-parse', 'HEAD'); const base = main, heads = new Map<number, string>();
  git('update-ref', 'refs/remotes/origin/main', main); git('update-ref', 'refs/heads/main', main); git('remote', 'add', 'origin', repo);
  const push = (pr: number, text: string) => {
    git('checkout', '-q', '-f', '--detach', base); mkdirSync(join(repo, dirname(FILES[pr]!)), { recursive: true }); writeFileSync(join(repo, FILES[pr]!), text);
    git('add', FILES[pr]!); git('commit', '-qm', `PR ${pr} ${text.length}`); const h = git('rev-parse', 'HEAD'); git('update-ref', `refs/pull/${pr}/head`, h); heads.set(pr, h);
    const slug = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(repo)?.[1] ?? null, now = Date.now(), at = localGitLatestPath(stateRoot, { slug, cwd: repo });
    const snapshot: LocalGitLatestState = { v: 1, slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr', prHeads: Object.fromEntries(heads), lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 };
    mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, JSON.stringify(snapshot));
  };
  for (const pr of Object.keys(FILES).map(Number)) push(pr, pr === FEWER ? CHECKS.replace(/.*two.*\n/, '') : `${FILES[pr]!.endsWith('.ts') ? '// ' : ''}PR ${pr}\n`);
  /** main takes another text for the file of this PR, so git cannot merge the two */
  const clash = (pr: number, /** main takes its line away again */ over = false, /** the text of the PR itself = the file is shared and git can merge the two */ text = 'main wrote this\n') => {
    git('checkout', '-q', '-f', '--detach', main); mkdirSync(join(repo, dirname(FILES[pr]!)), { recursive: true }); writeFileSync(join(repo, FILES[pr]!), text);
    if (over) rmSync(join(repo, FILES[pr]!));
    git('add', '-A', FILES[pr]!); git('commit', '-qm', 'main moves'); main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main); git('update-ref', 'refs/heads/main', main);
  };
  const did = join(dir, 'merged'), say = join(dir, 'say'), overlap = join(dir, 'overlap'); writeFileSync(did, '');
  // The land command: refuses a PR that is merged, then does what the scene says once (`say`), and notes a second one running beside it.
  writeFileSync(join(repo, 'op-direct-land-v2.sh'), `[ -d ${dir}/busy ] && touch ${overlap}\nmkdir ${dir}/busy 2>/dev/null\nsleep 0.05\nif grep -qx "$1" ${did}; then echo "REFUSE state=MERGED"; rc=4\n`
    + `elif [ -f ${say} ]; then w=$(cat ${say}); rm ${say}; [ "$w" = after ] && echo "$1" >> ${did}; echo 'HTTP 502: Bad Gateway (https://api.github.com/graphql)'; echo 'STOP merge rc=1'; rc=7\nelse echo "$1" >> ${did}; echo "$2" >> ${did}.heads; echo 'OK batch-preflight'; rc=0; fi\nrmdir ${dir}/busy 2>/dev/null\nexit $rc\n`);
  const merged = () => readFileSync(did, 'utf8').split('\n').filter(Boolean).map(Number);
  writeFileSync(join(repo, 'direct.sh'), `exec zsh ${join(repo, 'op-direct-land-v2.sh')} "$2" "$4"\n`);
  const told: string[] = [], mute = { on: false };
  const paths: LivePaths = { landDirect: ['sh', join(repo, 'direct.sh')], seatState: stateRoot, stateRoot, repo, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'), landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md'),
    tell: (key, to, body) => { told.push(`${to} ${key.split(':').at(-1)} ${body}`); if (mute.on) throw Error('the message store is damaged'); } };
  const reviews = loadReviewHoldPolicy();
  const review = (pr: number, verdict: 'pass' | 'fail') => writeFileSync(join(configRoot, 'review-results', `pr-${pr}-${heads.get(pr)!.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr), model: 'sim', verdict, securityFindings: [], shouldFix: [],
    findings: verdict === 'fail' ? [{ text: 'The refusal path is never exercised.', class: 'core' }] : [], mustFix: verdict === 'fail' ? ['The refusal path is never exercised.'] : [], reviewed: true, invalid: false, headCommit: heads.get(pr), at: new Date().toISOString() }));
  const info = (n: number): PrInfo => ({ number: n, head: heads.get(n)!, base: 'main', draft: false, state: merged().includes(n) ? 'MERGED' : 'OPEN', title: `Sim #${n}`, author: 'sim', files: [FILES[n]!] });
  const deps = { stateRoot, now: () => new Date(), async prNow(n: number) { return info(n); },
    receipt: (n: number, h: string) => ({ dir: join(stateRoot, 'green', `${n}-${h.slice(0, 12)}-sim`), head: h, host: 'sim', focused: [], rawDir: stateRoot }),
    reviewHold: (p: PrInfo) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'PASS', candidates: 0 }, postLand: true, now: Date.now(),
      reviews: createReviewIndex(configRoot, () => true)(p.number), waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'sim: one head per PR' }) }, reviews) } as unknown as LandDeps;
  for (const pr of heads.keys()) review(pr, 'pass');
  const set = async (key: string, value: string) => { const r = await setOpsValue({ key: `land-train.yaml#${key}`, value, by: 'OP', why: 'sim' } as never, { stateRoot } as never); if (!r.ok) throw Error(r.error); };
  await set('system_share_pct', '10'); await set('system_lands.named', 'docs,tests'); if (count) await set('system_lands.left', count);
  const setNow = (key: string, value: number | string) => { const store = OpsValueStore.open(stateRoot)!; try { store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); } finally { store.close(); } };
  for (const [pr, head] of heads) { const at = join(stateRoot, 'green', `${pr}-${head.slice(0, 12)}-sim`); mkdirSync(at, { recursive: true }); writeFileSync(join(at, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' })); }
  const mainIs = (status: 'red' | 'green', fixPr?: number, ageMin = 0) => { const at = mainRedStatePath(stateRoot); mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, JSON.stringify({ status, head: main, checkedAt: new Date(Date.now() - ageMin * 60_000).toISOString(), failingChecks: status === 'red' ? ['["ratchet",1,["RATCHET_TEST (fail) a test of main"]]'] : [], ...(status === 'red' ? { ratchetNames: ['a test of main'], fixPr } : {}) })); };
  return { dir, told, mute, mainIs, setNow, main: () => main, clash, paths, deps, heads, push, review, set, merged, took: () => existsSync(`${did}.heads`) ? readFileSync(`${did}.heads`, 'utf8').split('\n') : [], overlapped: () => existsSync(overlap), say: (w: 'before' | 'after') => writeFileSync(say, w) };
}
type World = Awaited<ReturnType<typeof world>>;

interface Scene { /** more of the look's own doors */ doors?: Partial<ServeDeps>; /** PRs one look reads */ window?: number; /** the resolve writes its rows and asks for repairs */ repair?: boolean; /** the share is asked before the check, as in the live line */ asks?: boolean; check?: (cars: readonly number[]) => CheckResult; during?: (w: World) => void | Promise<void>; atLock?: (w: World) => void; afterLand?: (w: World) => void; conflict?: number; dies?: 'before' | 'after'; again?: boolean; line?: string; broken?: boolean; opens?: boolean; opensOn?: string; /** true = opened */ open?: () => boolean; lane?: 'fast' | 'individual' | /** the live desk check, too */ 'desk' }
/** One life of the serve loop over these PRs. */
export async function serve(w: World, prs: readonly number[], s: Scene = {}) {
  const live0 = trainPolicyReader(w.paths.stateRoot), read = () => { const p = live0(); return s.window ? { ...p, intake: { ...p.intake, window: s.window } } : p; }, policy = read(), live = livePorts({ ...policy, intake: { ...policy.intake, idleSec: 1 } }, w.paths, () => {}, w.deps), events: Record<string, unknown>[] = [];
  const file = join(w.dir, `queue${s.line ?? ''}`), left = () => queue.read().map(l => l.pr).sort().join();
  if (!s.again) writeFileSync(file, '');
  const queue = fileQueueStore(file);
  if (!s.again) queue.requeue(prs.map(pr => ({ pr, note: `p1 head=${w.heads.get(pr)!.slice(0, 12)} receipt=${pr}-sim` })));
  let checked = false, clash = s.conflict, dies = s.dies, t = 0, ticks = 0, looks = 0;
  const ledger = (e: Record<string, unknown>) => { events.push(e); }, self = { ...live, ledger };
  const ports: TrainPorts = {
    main: async () => { if (clash) { w.clash(clash); clash = undefined; } return w.main(); }, now: () => t, ledger, systemSharePct: live.systemSharePct, unnamedKinds: live.unnamedKinds, landsLeft: live.landsLeft,
    build: async (m, cars) => { if (s.broken) throw Error('the graph stopped'); const b = await live.build.call(self, m, cars); events.push({ event: 'built', main: m, merged: b.merged.map(c => c.pr), conflicts: b.conflicts.map(c => c.car.pr) }); return b; },
    async check(_c, _m, cars) { if (cars.length && !checked) { checked = true; await s.during?.(w); } return s.check ? s.check(cars.map(c => c.pr)) : GREEN; },
    verifyReceipt: car => live.verifyReceipt!.call(self, car),
    async land(car: Car, receipt, signal) {
      if (dies === 'before') { dies = undefined; throw Error('SIGKILL'); }
      let asked = 0; const r = await live.land.call(self, car, receipt, signal, () => { if (++asked === 2) s.atLock?.(w); return true; });
      rmSync(`${w.paths.landLock}.pace.json`, { force: true }); // the seconds GitHub is given between two merges
      s.afterLand?.(w);
      if (dies === 'after') { dies = undefined; throw Error('SIGKILL'); }
      return r;
    },
  };
  if (s.lane) { ports.fast = { cut: () => false, post: async () => undefined, check: async (_c, _m, cars) => { checks.push(...cars.map(c => c.pr)); return GREEN; } }; if (s.lane === 'desk') Object.assign(ports, { fast: { ...live.fast!, cut: () => false, post: async () => undefined }, headVerdict: live.headVerdict, deskTicket: live.deskTicket, covers: live.covers }); ports.history = () => s.lane !== 'fast' ? [{ event: 'individual.open', at: new Date(0).toISOString() }] : []; }
  const checks: number[] = [], opened = async () => { if (s.opens && events.some(e => e.event === (s.opensOn ?? 'train.none-left'))) { s.opens = s.open ? !s.open() : false; if (!s.open) await w.set('system_lands.left', '1'); } };
  const deps: ServeDeps = { queue, ...s.doors, ...(s.lane === 'desk' ? { cheapPending: (key: string) => ['queued', 'running'].includes(liveDeskStore(w.paths.stateRoot).read(key)?.status ?? '') } : {}), currentPolicy: read, readNow: car => readNow(w.paths, car), ...(s.asks ? { notOurs: car => systemTakes(w.paths, car.pr, car.head) } : {}), ...(s.lane === 'individual' || s.lane === 'desk' ? { individual: individualLane(ports, w.paths.stateRoot) } : {}),
    resolve: numbers => resolveCars(numbers, w.paths, w.deps, undefined, () => null, s.repair ? { ledger } : undefined), runTrain: (cars, hooks) => runLandTrain(cars, ports, read(), { root: mkdtempSync(join(w.dir, 'run-')), ...(hooks?.onCarLeft ? { onCarLeft: hooks.onCarLeft } : {}) }),
    breaker: createLoopBreaker(() => parseNoSpinPolicy(readFileSync(NO_SPIN_POLICY_FILE, 'utf8')).loop), card: to => { events.push({ event: 'card', to }); },
    ledger, now: () => t, wait: async ms => { ticks++; t += ms; if (ticks > 3) await opened(); await new Promise(done => setTimeout(done, 50)); }, stop: () => ticks > 40 || ++looks > 200 || !queue.read().length };
  await serveQueue(deps, read()).catch(e => { events.push({ event: 'died', why: String(e) }); });
  return { merged: w.merged().sort().join(), count: (event: string) => events.filter(e => e.event === event).length, has: (event: string, pr?: number) => events.some(e => e.event === event && (pr === undefined || e.pr === pr)), events, checks, left: left() };
}
const both = `${DOC},${TEST}`;

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  // the graph itself stops on an error: nothing is merged, no PR leaves the queue, someone is told, it does not spin, and with the share at 0 the hand line has them again
  'GRAPH-STOPS': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { broken: true }); await w.set('system_share_pct', '0'); const share = trainPolicyReader(w.paths.stateRoot)().systemSharePct;
    return (r.merged === '' && r.left === both && r.has('card') && r.events.filter(e => e.event === 'train.serve-error' || e.event === 'train.serve-start').length < 60 && !systemOwns(DOC, share)) || r; },
  // docs and a test land, and so does a docs PR whose number used to fall outside the share; code and a PR that takes lines out of a test do not
  'LANDS-WHAT-IS-NAMED': async root => { const w = await world(root), r = await serve(w, [DOC, TEST, CODE, FEWER, HAND]); return (r.merged === `${both},${HAND}` && r.has('train.needs-person', CODE) && r.has('train.needs-person', FEWER) && !r.has('train.shadow-verdict', HAND)) || r; },
  // the check has no result on either host
  'NO-RESULT': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { check: () => NONE }); return (r.merged === both && r.has('train.unmeasured-lands')) || r; },
  // the author pushes while the check runs: that head is not merged, its train-mate is
  'HEAD-MOVED': async root => { const w = await world(root), old = w.heads.get(DOC), r = await serve(w, [DOC, TEST], { during: x => x.push(DOC, 'a new text\n') }), built = r.events.some(e => e.event === 'built' && String(e.merged) === both); return (built && !w.took().includes(old!) && w.took().includes(w.heads.get(TEST)!)) || { ...r, old, took: w.took() }; },
  'CONFLICT': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { conflict: DOC }); return (r.merged === `${TEST}` && r.left === `${DOC}` && r.events.some(e => e.event === 'built' && String(e.conflicts) === `${DOC}`)) || r; },
  // main has a type error: nobody waits. main fails a test: nobody lands on it
  'MAIN-RED-TYPES': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { check: () => MAIN_TYPES }); return (r.merged === both && r.has('train.main-types-red')) || r; },
  'MAIN-RED-TEST': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { check: () => MAIN_TEST }); return (r.merged === '') || r; },
  // a person's hold: before boarding, during the check, and while the car waits for the merge lock
  'HELD': async root => { const w = await world(root); setHold(w.paths.stateRoot, DOC, 'the receipt says a real device was used', 'OP'); const r = await serve(w, [DOC, TEST]); return (r.merged === `${TEST}`) || r; },
  'HELD-DURING-CHECK': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { during: x => setHold(x.paths.stateRoot, DOC, 'wait', 'OP') }); return (r.merged === `${TEST}`) || r; },
  'HELD-AT-THE-LOCK': async root => { const w = await world(root), r = await serve(w, [DOC], { atLock: x => setHold(x.paths.stateRoot, DOC, 'wait', 'OP') }); return (r.merged === '' && r.has('train.held-at-merge', DOC)) || r; },
  // a review FAIL that comes during the check, and one at the lock
  'REVIEW-FAIL': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { during: x => x.review(DOC, 'fail') }); return (r.merged === `${TEST}`) || r; },
  'REVIEW-FAIL-AT-THE-LOCK': async root => { const w = await world(root), r = await serve(w, [DOC], { atLock: x => x.review(DOC, 'fail') }); return (r.merged === '' && r.has('train.review-fail-at-merge', DOC)) || r; },
  // two lines take the same PR at once: one merge, one at a time
  'TWO-LINES': async root => { const w = await world(root), [a, b] = await Promise.all([serve(w, [DOC, TEST]), serve(w, [DOC, TEST], { line: '-2' })]); return (w.merged().sort().join() === both && !w.overlapped()) || { a, b }; },
  // GitHub fails the merge call: before it merged, the PR is tried again; after it merged, it is not merged twice
  'GITHUB-ERROR': async root => { const w = await world(root); w.say('before'); const r = await serve(w, [DOC]); return (r.merged === `${DOC}` && r.has('train.land-held', DOC)) || r; },
  'GITHUB-ERROR-AFTER-MERGE': async root => { const w = await world(root); w.say('after'); const r = await serve(w, [DOC, TEST]); return (r.merged === both) || r; },
  // the machine dies around the merge and the loop starts again with the same queue
  'DIES-BEFORE-MERGE': async root => { const w = await world(root), first = await serve(w, [DOC, TEST], { dies: 'before' }), r = await serve(w, [], { again: true }); return (r.merged === both) || { first, r }; },
  'DIES-AFTER-MERGE': async root => { const w = await world(root), first = await serve(w, [DOC, TEST], { dies: 'after' }), r = await serve(w, [], { again: true }); return (r.merged === both) || { first, r }; },
  // the operator opens one landing: one PR lands and the train stops by itself; one more lets the next one land
  'ONE-LEFT': async root => { const w = await world(root, '1'), first = await serve(w, [DOC, TEST]), one = first.merged; await w.set('system_lands.left', '1'); const next = await serve(w, [], { again: true });
    return (/^\d+$/.test(one) && first.has('train.none-left') && next.merged === both) || { first, next }; },
  // nobody opened a number: nothing lands
  'NONE-OPENED': async root => { const w = await world(root, ''), r = await serve(w, [DOC, TEST]); return (r.merged === '' && r.has('train.none-left', DOC)) || r; },
  // two lines wait for the same last landing
  'ONE-LEFT-TWO-LINES': async root => { const w = await world(root, '1'), [a, b] = await Promise.all([serve(w, [DOC]), serve(w, [TEST], { line: '-2' })]); return /^\d+$/.test(w.merged().join()) || { a, b }; },
  // the one that lost at the lock waits for the count like any other: one row, no second check
  'ONE-LEFT-LOST-AT-THE-LOCK': async root => { const w = await world(root, '1'), r = await serve(w, [DOC], { atLock: x => { systemLandings(x.paths.stateRoot).take(TEST); } }); return (r.merged === '' && r.count('train.none-left') === 1 && r.count('built') === 1) || r; },
  // the operator writes 100 → 1 while a car waits at the lock: the new count is one, whatever the car saw before
  'COUNT-CHANGES-AT-THE-LOCK': async root => { const w = await world(root, '100'); let asked = false; const r = await serve(w, [DOC, TEST], { atLock: x => { if (!asked) { asked = true; x.setNow('system_lands.left', 1); } } }); return (/^\d+$/.test(r.merged) && r.has('train.none-left')) || r; },
  // the operator writes 1 again while the same loop runs: the waiting PR wakes for it and is asked once
  'ONE-MORE-WAKES': async root => { const w = await world(root, '1'), r = await serve(w, [DOC, TEST], { opens: true }); return (r.merged === both && r.count('train.none-left') === 1) || r; },
  'ONE-MORE-WAKES-FAST': async root => { const w = await world(root, '1'), r = await serve(w, [DOC, TEST], { opens: true, lane: 'fast' }); return (r.merged === both && r.count('train.none-left') === 1 && r.checks.length > 1) || r; },
  'ONE-MORE-WAKES-INDIVIDUAL': async root => { const w = await world(root, '1'), r = await serve(w, [DOC, TEST], { opens: true, lane: 'individual' }); return (r.merged === both && r.count('train.none-left') === 1 && r.count('individual.landed') === 2) || r; },
  // a copied policy names the kinds and says nothing of a count, and nobody opened one
  'NO-COUNT-IN-THE-POLICY': async () => { const p = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8').replace(/^  left: 0\n/m, '')); return p.systemLands?.left === 0 || p.systemLands; },
  // the merge call fails: the same PR tries again with the landing it took
  'ONE-LEFT-RETRY': async root => { const w = await world(root, '1'); w.say('before'); const r = await serve(w, [DOC]); return (r.merged === `${DOC}` && r.has('train.land-held', DOC)) || r; },
  // the operator turns it off, or takes the kind away, while a car waits at the lock: that car is not merged and says why
  'TURNED-OFF-AT-THE-LOCK': async root => { const w = await world(root), r = await serve(w, [DOC], { atLock: x => { x.setNow('system_share_pct', 0); } }); return (r.merged === '' && r.count('train.shadow-verdict') === 1) || r; },
  'KIND-TAKEN-AT-THE-LOCK': async root => { const w = await world(root), r = await serve(w, [DOC], { atLock: x => { x.setNow('system_lands.named', 'none'); } }); return (r.merged === '' && r.has('train.needs-person', DOC)) || r; },
  // the share is 0 at the lock and open again after it, then the kind is taken at the next lock: each wait says its own reason, never «no landings left»
  'TWO-REASONS-AT-THE-LOCK': async root => { const w = await world(root); let n = 0; const r = await serve(w, [DOC], { atLock: x => { if (++n === 1) x.setNow('system_share_pct', 0); else x.setNow('system_lands.named', 'none'); }, afterLand: x => { if (n === 1) x.setNow('system_share_pct', 10); } });
    return (r.merged === '' && r.events.filter(e => /shadow-verdict|needs-person|none-left/.test(String(e.event))).map(e => e.event).join() === 'train.shadow-verdict,train.needs-person' && String(r.events.find(e => e.event === 'train.needs-person')!.kinds) === 'docs') || r; },
  // the merge command of a PR fails after it took the last landing; the operator writes 1 again: one landing in all, never two
  'ONE-MORE-AFTER-A-FAILURE': async root => { const w = await world(root, '1'); w.say('before'); let wrote = false; const r = await serve(w, [DOC, TEST], { afterLand: x => { if (!wrote) { wrote = true; x.setNow('system_lands.left', 1); } } });
    return (wrote && r.has('train.land-held') && /^\d+$/.test(r.merged) && r.count('train.none-left') === 1) || r; },
  // a test of main is red: no landing waits for its repair, neither when the car boards nor when main turns red at the lock. MAIN-RED-TEST
  // above holds the other half: a car whose own check is red is not merged
  'MAIN-RED-LANDS': async root => { const w = await world(root); w.mainIs('red', TEST); const r = await serve(w, [DOC, TEST]), a = await world(root), late = await serve(a, [DOC], { atLock: () => a.mainIs('red') });
    return (r.merged === both && late.merged === String(DOC)) || { r, late }; },
  // share 25, docs and tests, one landing left (12-23 10:01): the hand line asks the same door per PR. Code and a PR that takes test lines out are the
  // hand line's; a number that used to fall outside the share is not. When the count is used up every PR is. No PR is left without a line
  'EVERY-PR-HAS-A-LINE': async root => { const w = await world(root, '1'); await w.set('system_share_pct', '25'); const said: string[] = [], cli = new Command(); registerLandTrainCommand(cli, { paths: () => w.paths, print: x => { said.push(x); } });
    const ask = async () => { said.length = 0; await cli.parseAsync(['train', 'share', ...[...w.heads].map(([pr, head]) => `${pr}@${head}`)], { from: 'user' }); return said.map(x => x.split(' ').slice(0, 2).join(' ')).sort().join(); };
    const all = (system: number[]) => [...w.heads.keys()].map(pr => `${pr} ${system.includes(pr) ? 'system' : 'hand'}`).sort().join();
    // The landing that was taken is still the system's; every other PR the count can no longer cover is the hand line's.
    const before = await ask(), r = await serve(w, [CODE, FEWER, DOC]), after = await ask(); return (before === all([DOC, TEST, HAND]) && r.merged === `${DOC}` && after === all([DOC])) || { before, after, r }; },
  // 12-24 17:06: the 100 opened landings were used up, the system stood 38 minutes and nobody was told. The owner of landing hears it below the warn line and at none,
  // each once a count; a new count starts silent, 0 percent is silent, and a message store that fails costs no landing
  'RUNS-LOW': async root => { const w = await world(root, '2'); await w.set('system_lands.warn_left_pct', '60'); const first = await serve(w, [DOC, TEST]), said = w.told.map(t => t.split(' ').slice(0, 6).join(' ')), row = first.events.filter(e => e.event === 'train.landings-low').map(e => [e.left, e.of]);
    const b = await world(root, '1'); b.mute.on = true; const damaged = await serve(b, [DOC]), c = await world(root, '1'); await c.set('system_lands.warn_left_pct', '0'); const off = await serve(c, [DOC]), d = await world(root, '100'), plenty = await serve(d, [DOC, TEST]);
    return (first.merged === both && JSON.stringify(said) === JSON.stringify(['TRAIN-MANAGER low The system may land', 'TRAIN-MANAGER none The system has used']) && JSON.stringify(row) === '[[1,2],[0,2]]'
      && damaged.merged === `${DOC}` && b.told.length === 1 && off.merged === `${DOC}` && !c.told.length && plenty.merged === both && !d.told.length) || { said, row, first, damaged, off, plenty }; },
  // the operator turns it off while a train is on its way: nothing more is merged
  'TURNED-OFF': async root => { const w = await world(root), r = await serve(w, [DOC, TEST], { during: x => x.set('system_share_pct', '0') }); return (r.merged === '' && r.has('train.shadow-verdict', DOC)) || r; },
};
export const CASE_NAMES = Object.keys(CASES);
export async function redOf(name: string, root: string): Promise<string | null> { const r = await CASES[name]!(root); return r === true ? null : JSON.stringify(r, (key, v) => key === 'events' ? (v as Record<string, unknown>[]).map(e => [e.event, e.pr, String(e.why ?? e.error ?? e.detail ?? '').slice(0, 90)].filter(Boolean).join(' ')).slice(-14) : v); }
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `CANARY-DOORS-${name}`, title: `The train lands docs and tests by itself: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
