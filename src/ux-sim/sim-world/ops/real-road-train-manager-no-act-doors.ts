// Real landing-check runner, its on-disk receipt, and the train's admission.
// The pull-request and the remote host are the only simulated boundaries.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchOnce } from '../../../kit/gate-desk/index.js';
import { livePorts } from '../../../land-graph/train/live.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import { liveDeskStore, loadJobKinds, loadPregateRatchet, runJobOnce } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, claimPullEnvelope, makePullReceiptUpload } from '../../../kit/gate-desk/pull.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REAL-ROAD-TRAIN-MANAGER-NO-ACT-DOORS',
  title: 'The train follows a checked change across heads',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), home = join(root, 'host');
    mkdirSync(repo, { recursive: true }); mkdirSync(join(home, 'mirror'), { recursive: true });
    const mirror = join(home, 'mirror/elanous-agent.git');
    const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    const put = (name: string, text: string) => { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), text); };
    const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    put('package.json', '{"name":"sim-check","version":"1.0.0"}\n');
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
    // The remote checkout is tiny but contains the shipped list's declared ratchet paths.
    const ratchets = loadPregateRatchet()!;
    for (const path of ratchets.tests) {
      const name = path.replace('*ratchet*', 'fixture-ratchet').replace('*', 'fixture');
      put(name, "import {test} from 'bun:test'; test('fixture ratchet',()=>{});\n");
    }
    put('value.ts', 'export const value = 0;\n');
    // A distant importer forces the real check's reverse-import discovery; a green on
    // the new head must not be reused after this importer turns red.
    put('tests/value.test.ts', "import {test,expect} from 'bun:test'; import {value} from '../value'; test('value stays below two',()=>expect(value).toBeLessThan(2));\n");
    const main = commit(); git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-qb', 'feature');
    put('value.ts', 'export const value = 1;\n'); const green = commit();
    // A different commit with the same parent and tree represents the same PR change.
    const sameChange = git('commit-tree', `${green}^{tree}`, '-p', main, '-m', 'same change, new head');
    assert.notEqual(sameChange, green);
    put('value.ts', 'export const value = 2;\n'); const red = commit();
    git('remote', 'add', 'origin', repo);
    const init = spawnSync('git', ['init', '--bare', '-q', mirror], { encoding: 'utf8' }); assert.equal(init.status, 0, init.stderr);
    const runner: GateRemoteRunner = {
      local(cmd, args) {
        // Git's network target is the synthetic host's bare repository, not the real fleet.
        const mapped = args[0] === 'push' ? args.map(a => a.startsWith('sim-host:') ? mirror : a) : args;
        const r = spawnSync(cmd, mapped, { cwd: repo, encoding: 'utf8' });
        return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      },
      ssh() { throw Error('No SSH in the synthetic pull host'); },
    };
    const kinds = loadJobKinds(), policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const runCheck = async (state: string, head: string) => {
      const store = liveDeskStore(state), car: Car = { pr: 101, head, files: ['value.ts'], changedLines: 1, priorRefusals: 0, receipt: 'synthetic-pregate' };
      const ledgerFile = join(state, 'train.jsonl'); mkdirSync(state, { recursive: true }); writeFileSync(ledgerFile, '');
      const live = livePorts(policy, { stateRoot: state, seatState: state, tools: join(root, 'tools'), repo, ledgerFile,
        landLock: join(state, 'land.lock'), predictorFile: join(state, 'predictor.json'), knowhowFile: join(state, 'knowhow.md') }, () => {}, {} as LandDeps);
      const pending = await live.fast!.check(head, main, [car]);
      assert.equal(pending.verdict, 'unmeasured');
      const key = pending.waiting?.[101]; assert.ok(key);
      dispatchOnce(store, kinds, { nowMs: Date.now(), runnerHost: 'hq-sim', room: () => [{ host: 'sim-host', free: 1 }], launch: () => process.pid, alive: () => true, kill: () => {} });
      const assigned = store.read(key); assert.equal(assigned?.status, 'running', JSON.stringify(assigned));
      const options = { expectedAttempt: assigned!.attempt, pregateBoundary: { runner, seatState: state, pull: true } };
      const staged = runJobOnce(state, key, Date.now, options); assert.ok(staged?.remoteRun, JSON.stringify(staged));
      const envelope = claimPullEnvelope(state, 'sim-host', Date.now()); assert.ok(envelope);
      // Execute the actual script the entry sent to its host, including checkout and check.
      const env = { ...process.env, HOME: home, ELANOUS_GATE_RUNS_DIR: join(home, 'runs') };
      // A simulated host has its own slot locks; never contend with this machine's real gate hosts.
      assert.ok(envelope.script.includes('/tmp/elanous-gate-remote-slots'));
      const script = envelope.script.replaceAll('/tmp/elanous-gate-remote-slots', join(home, 'slots'));
      const child = spawnSync('sh', ['-s'], { input: script, cwd: home, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
      assert.equal(child.status, 0, `${child.stderr}\n${child.stdout}`);
      const upload = makePullReceiptUpload(envelope, { rc: child.status, ms: 1, stdout: child.stdout, stderr: child.stderr });
      assert.equal(acceptPullReceipt(state, upload).ok, true);
      const done = runJobOnce(state, key, Date.now, options); assert.equal(done?.status, 'done', JSON.stringify(done));
      assert.ok(done?.result?.receiptPath); const receipt = JSON.parse(readFileSync(done.result.receiptPath, 'utf8'));
      return { store, key, receipt, answer: await live.fast!.check(head, main, [car]) };
    };
    const carried = await runCheck(join(root, 'green'), sameChange);
    assert.equal(carried.receipt.head, sameChange); assert.equal(carried.answer.verdict, 'green');
    const good = await runCheck(join(root, 'green'), green);
    assert.equal(good.receipt.head, green); assert.equal(good.receipt.main, main); assert.deepEqual(good.receipt.failures, []);
    assert.equal(good.answer.verdict, 'green');
    const ride = async (head: string, checked: typeof good, moveTo?: string, fastOnly = false) => {
      const car: Car = { pr: 101, head, files: ['value.ts'], changedLines: 1, priorRefusals: 0, receipt: 'synthetic-pregate' };
      git('update-ref', 'refs/pull/101/head', head);
      const state = dirname(checked.store.root), ledgerFile = join(state, 'train.jsonl');
      writeFileSync(ledgerFile, '');
      const pr = () => ({ number: 101, head: git('rev-parse', 'refs/pull/101/head'), state: 'OPEN', draft: false, base: 'main', body: '' });
      const deps = { stateRoot: state, prNow: async () => pr(), listPrs: async () => [pr()],
        receipt: () => null, reviewHold: () => ({ admit: true, via: 'clear' }) } as unknown as LandDeps;
      const live = livePorts(policy, { stateRoot: state, seatState: state, tools: join(root, 'tools'), repo, ledgerFile,
        landLock: join(state, 'land.lock'), predictorFile: join(state, 'predictor.json'), knowhowFile: join(state, 'knowhow.md') }, () => {}, deps);
      const landed: string[] = [], events: Record<string, unknown>[] = [];
      let moved = false;
      const ports: TrainPorts = {
        now: Date.now, ledger: row => { events.push(row); }, main: live.main,
        build: live.build,
        ...(fastOnly ? {} : { verifyReceipt: live.verifyReceipt }),
        check: async () => { throw Error('expected fast landing check'); },
        fast: { ...live.fast!, cut: () => false, post: async () => {}, check: async (...args) => {
          const result = await live.fast!.check(...args); if (moveTo && !moved) { git('update-ref', 'refs/pull/101/head', moveTo); moved = true; } return result;
        } },
        headVerdict: live.headVerdict,
        land: async (c, receipt) => { assert.equal(c.head, git('rev-parse', 'refs/pull/101/head')); assert.equal(receipt.prs[String(c.pr)], c.head); landed.push(c.head); return { landed: true, detail: 'simulated merge' }; },
      };
      const result = await runLandTrain([car], ports, policy, { root: join(root, `train-${head.slice(0, 8)}-${moveTo ?? 'still'}-${fastOnly}`) });
      return { result, landed, events };
    };
    const taken = await ride(green, good); assert.deepEqual(taken.landed, [green]);
    assert.equal(taken.result.status, 'done'); assert.deepEqual(taken.result.landed.map(x => x.head), [green]);
    const moved = await ride(green, good, red); assert.deepEqual(moved.landed, []);
    assert.ok(moved.result.sentBack.some(x => x.pr === 101 && x.why.includes('reboard-wait')), JSON.stringify(moved.result));
    const followed = await ride(green, good, sameChange);
    assert.deepEqual(followed.landed, [sameChange]);
    assert.equal(followed.result.status, 'done');
    assert.deepEqual(followed.result.landed.map(x => x.head), [sameChange]);
    assert.ok(followed.events.some(x => x.event === 'train.car-follow' && x.from === green && x.to === sameChange), JSON.stringify(followed.events));
    const bad = await runCheck(join(root, 'red'), red);
    assert.equal(bad.receipt.head, red); assert.ok(bad.receipt.failures.includes('tests/value.test.ts > value stays below two'), JSON.stringify(bad.receipt));
    assert.equal(bad.answer.verdict, 'red'); assert.ok(bad.answer.detail.includes('value stays below two'), JSON.stringify(bad.answer));
    const admittedRed = await ride(red, bad); assert.deepEqual(admittedRed.landed, []);
    assert.ok(admittedRed.result.sentBack.some(x => x.pr === 101 && x.why.includes('reboard-wait')), JSON.stringify(admittedRed.result));
    // Isolate the fast check after the live admission has already refused this red head.
    const refused = await ride(red, bad, undefined, true); assert.deepEqual(refused.landed, []);
    assert.ok(refused.result.culprits.some(x => x.pr === 101 && x.head === red && x.evidence?.includes('value stays below two')), JSON.stringify(refused.result));
    ctx.recorder.event('check-to-train', { green: good.receipt, moved: moved.result, followed: followed.result, admittedRed: admittedRed.result, red: bad.receipt, redAnswer: bad.answer, refused: refused.result });
    return { ok: true };
  },
}];
