import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cheapChecks, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { dispatchOnce } from '../../../kit/gate-desk/index.js';
import { planScale } from '../../../kit/gate-desk/capacity.js';
import { liveDeskStore, loadCapacityPolicy, loadJobKinds, loadPregateRatchet, runJobOnce } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload } from '../../../kit/gate-desk/pull.js';
import { livePaths, livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';

test('fast lane → desk → ten pull measurements → nine green, one new ratchet red, conflicting main invalidates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-sim-'));
  try {
    const cwd = join(root, 'repo');
    mkdirSync(join(cwd, 'scripts'), { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', ...args], { cwd });
      if (r.exitCode) throw Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    const put = (path: string, text: string) => writeFileSync(join(cwd, path), text);
    function commit() {
      git('add', '.');
      git('commit', '-qm', 'fixture');
      return git('rev-parse', 'HEAD');
    }
    git('init', '-qb', 'main');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'user.name', 'SimKit');
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS')");
    put('value.ts', 'export const value = 0');
    put('guard.test.ts', `import {test,expect} from 'bun:test'; import {value} from './value';
      test('existing debt', () => expect(1).toBe(2));
      test('ratchet limit', () => expect(value).toBeLessThan(10));`);
    const main = commit();
    git('update-ref', 'refs/remotes/origin/main', main);
    const cars = Array.from({ length: 10 }, (_, i) => {
      git('checkout', '-q', '--detach', main);
      put('value.ts', 'export const value = ' + (i + 1));
      return { pr: i + 1, head: commit(), files: ['value.ts'], receipt: 'green', priorRefusals: 0, changedLines: 1 };
    });
    const fast = livePorts(parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8')),
      { ...livePaths(), repo: cwd, stateRoot: root }).fast!;
    expect((await fast.check(main, main, cars)).verdict).toBe('unmeasured');
    const store = liveDeskStore(root), kinds = loadJobKinds(), nowMs = Date.parse(store.list()[0]!.queuedAt);
    const scale = planScale({ jobs: store.list(), kinds, policy: loadCapacityPolicy(), room: {}, rows: [], state: { lanes: {} }, nowMs });
    const capacity = loadCapacityPolicy();
    const demand = Math.ceil(cars.length * capacity.estDefaultMin['cheap-check']! / capacity.targetWaitMin['cheap-check']!);
    expect(scale.lanes.find(l => l.lane === 'cheap-check' && l.queued === cars.length)?.needSlots).toBe(demand);
    const hosts = Array.from({ length: 10 }, () => randomUUID());
    // Cheap checks are limited to one per host, even across dispatch passes.
    const launched = cars.flatMap(() => dispatchOnce(store, kinds, { nowMs, runnerHost: 'sim-runner', alive: () => true, kill() {},
      room: lane => lane === 'cheap-check' ? hosts.map(host => ({ host, free: 1, slotCap: 1 })) : [], launch: () => process.pid }).launched);
    expect(launched).toHaveLength(10);
    expect(new Set(launched.map(row => row.host)).size).toBe(10);
    const policy = { ...loadPregateRatchet()!, tests: ['guard.test.ts'] };
    const rows = store.list().map(job => {
      const id = randomUUID().replaceAll('-', '');
      store.write({ ...job, remoteRun: { id, transport: 'pull', delta: null } });
      git('checkout', '-q', '--detach', job.params.head!);
      const r = Bun.spawnSync(['bun', '-e', cheapScript(job.params, policy)], { cwd });
      if (!r.stdout.length) throw Error(r.stderr.toString());
      const upload = makePullReceiptUpload({ id, host: job.host!, head: job.params.head!, jobKey: job.key, attempt: job.attempt },
        { rc: 0, ms: 1, stdout: r.stdout.toString(), stderr: '\n__GATE_REMOTE_RC=' + r.exitCode + '\n' });
      expect(acceptPullReceipt(root, upload).ok).toBe(true);
      const done = runJobOnce(root, job.key)!;
      return JSON.parse(readFileSync(done.result!.receiptPath!, 'utf8'));
    });
    expect(rows.filter(r => r.verdict === 'GREEN')).toHaveLength(9);
    expect(rows.filter(r => r.verdict === 'RED').map(r => r.failures)).toEqual([['guard.test.ts > ratchet limit']]);
    expect((await fast.check(main, main, cars)).verdict).toBe('red');
    const green = cars.slice(0, -1);
    expect(cheapChecks(store, kinds, main, green, nowMs).verdict).toBe('green');
    git('checkout', '-q', '--detach', main);
    put('value.ts', 'export const value = -1');
    const tip = commit();
    git('update-ref', 'refs/remotes/origin/main', tip);
    expect((await fast.check(tip, tip, green)).verdict).toBe('unmeasured');
    expect(store.list().filter(j => j.params.main === tip && j.status === 'queued')).toHaveLength(9);
    git('checkout', '-q', '--detach', green[0]!.head);
    const conflict = Bun.spawnSync(['bun', '-e', cheapScript({ head: green[0]!.head, main: tip }, policy)], { cwd });
    expect(JSON.parse(conflict.stdout.toString()).failures).toEqual(['merge conflict']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, loadPregateRatchet()!.perTestTimeoutSec! * 1000);
