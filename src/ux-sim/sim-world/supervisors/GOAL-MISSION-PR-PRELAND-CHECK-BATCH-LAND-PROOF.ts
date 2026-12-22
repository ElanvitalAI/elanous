import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { loadPregateRatchet } from '../../../kit/gate-desk/live.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic git + clock + remote boundaries; real cheap-check program, queue and graph runner.
// Mutations: omit reverse import closure → missing RED; omit window gate → premature land.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-PR-PRELAND-CHECK-BATCH-LAND-PROOF',
  title: 'Mission pre-land checks find importing-test regressions and land only in a checked window',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(join(repo, 'tests'), { recursive: true });
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(['git', ...args], { cwd: repo });
      assert.equal(r.exitCode, 0, r.stderr.toString());
      return r.stdout.toString().trim();
    };
    const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
    const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
    put('value.ts', 'export const value = 0;');
    put('bridge.ts', "#!/usr/bin/env bun\nexport {value} from './value.js';");
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');");
    put('ratchet.test.ts', "import {test,expect} from 'bun:test'; test('existing debt',()=>expect(1).toBe(2));");
    put('tests/consumer.test.ts', "import {test,expect} from 'bun:test'; import {value} from '../bridge.js'; test('consumer limit',()=>expect(value).toBeLessThan(2));");
    put('tests/direct.test.ts', "import {test,expect} from 'bun:test'; test('direct limit',async()=>expect((await import('../value.js')).value).toBeLessThan(2));");
    // Long enough that bun repeats each failure in a summary at the end (PRELAND-RED-READ-AS-INFRA).
    put('tests/many.test.ts', "import {test,expect} from 'bun:test'; import '../bridge.js'; for (let i=0;i<60;i++) test('filler '+i,()=>expect(i).toBe(i));");
    const main = commit();
    git('update-ref', 'refs/remotes/origin/main', main);
    put('value.ts', 'export const value = 1;'); const green = commit();
    put('value.ts', 'export const value = 2;'); const red = commit();
    const policy = { ...loadPregateRatchet()!, tests: ['ratchet.test.ts', 'newer-than-main.test.ts'] }; // the list may name a ratchet the pinned main lacks
    const measure = (head: string) => {
      git('checkout', '-q', '--detach', head);
      // A gate host is not an agent shell: under these flags bun drops the closing failure summary and the scene would not see it.
      const { CLAUDECODE: _c, AGENT: _a, REPL_ID: _r, ...env } = process.env;
      const result = Bun.spawnSync(['bun', '-e', cheapScript({ head, main }, policy)], { cwd: repo, env });
      assert.ok(result.stdout.length, result.stderr.toString());
      const row = JSON.parse(result.stdout.toString());
      assert.equal(row.main, main); assert.equal(row.head, head);
      assert.equal(git('rev-parse', 'refs/elanous/preland/main'), main);
      return { row, rc: result.exitCode };
    };
    assert.deepEqual(measure(green).row.failures, []); // the same pinned main's debt is not new
    const regression = measure(red);
    assert.equal(regression.rc, 1);
    assert.deepEqual(regression.row.failures.sort(), ['tests/consumer.test.ts > consumer limit', 'tests/direct.test.ts > direct limit']);
    git('checkout', '-q', '--detach', main);
    git('rm', '-q', 'ratchet.test.ts');
    assert.deepEqual(measure(commit()).row.failures, ['Missing ratchet ratchet.test.ts']);
    ctx.recorder.event('preland.importer-delta', regression.row);

    const trainPolicy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const car: Car = { pr: 1, head: green, files: ['value.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
    let clock = Date.parse('2026-12-21T00:00:00Z');
    let lines: QueueLine[] = [{ pr: 1, note: 'p0 mission-harvest CELL · head=' + green }];
    const events: Record<string, unknown>[] = [], landed: number[] = [], checked: string[] = [];
    const ports: TrainPorts = {
      now: () => clock, ledger: row => { events.push(row); },
      main: async () => main,
      build: async (_main, cars) => ({ commit: green, merged: [...cars], conflicts: [] }),
      check: async () => { throw Error('Expected the fast lane'); },
      fast: { cut: () => false, post: async () => 'queued', check: async (_commit, pinned, cars) => {
        assert.equal(pinned, main); checked.push(...cars.map(c => c.head));
        return { verdict: 'green', detail: 'synthetic gate-host result' };
      } },
      land: async (c, receipt, _signal, beforeLand) => {
        assert.equal(beforeLand?.(), true);
        assert.equal(receipt.prs[String(c.pr)], c.head); // live land port uses this as --match-head-commit
        landed.push(clock); return { landed: true, detail: 'synthetic remote merge' };
      },
    };
    let spins = 0;
    await serveQueue({
      individual: { available: () => true, select: cars => cars, trainLedger() {},
        runner: () => async () => { throw Error('Mission bypassed the train graph'); } },
      queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: back => { lines.push(...back); } },
      resolve: async prs => ({ cars: prs.includes(1) ? [car] : [], skipped: [] }),
      ledger: row => { events.push(row); }, now: () => clock,
      runTrain: async cars => {
        assert.equal(cars[0]!.missionCell, 'CELL');
        return runLandTrain(cars, ports, trainPolicy, { root: join(ctx.universeRoot, 'graph') });
      },
      wait: async () => { clock += 1000; await new Promise(r => setTimeout(r, 1)); },
      stop: () => { assert.ok(++spins < 2000, 'queue did not converge'); return landed.length > 0; },
    }, trainPolicy);
    assert.deepEqual(landed, [Date.parse('2026-12-21T00:01:00Z')]);
    assert.equal(events.filter(e => e.event === 'train.landed').length, 1);
    assert.ok(events.some(e => e.event === 'train.mission-window' && e.until === Date.parse('2026-12-21T00:01:00Z')));
    ctx.recorder.event('preland.window', { landed, checked });

    // The author moves the head after check: the existing graph must check the replacement.
    let moved = false;
    checked.length = 0; landed.length = 0;
    const shifted = await runLandTrain([{ ...car, missionCell: 'CELL' }], {
      ...ports, verifyReceipt: async () => ({ reviewRequired: false, head: moved ? red : green }),
      fast: { ...ports.fast!, check: async (_c, _m, cars) => {
        checked.push(...cars.map(c => c.head)); moved = true;
        return { verdict: cars.some(c => c.head === red) ? 'red' : 'green', detail: 'head recheck' };
      } },
    }, trainPolicy, { root: join(ctx.universeRoot, 'moved') });
    assert.ok(checked.includes(red)); assert.equal(shifted.landed.length, 0);
    let checkedBeforeClose = false;
    const closed = await runLandTrain([{ ...car, missionCell: 'CELL' }], {
      ...ports, verifyReceipt: async () => {
        if (checkedBeforeClose) clock = Date.parse('2026-12-21T00:02:00Z');
        return { reviewRequired: false, head: green };
      },
      fast: { ...ports.fast!, check: async () => { checkedBeforeClose = true; return { verdict: 'green', detail: 'green' }; } },
    }, trainPolicy, { root: join(ctx.universeRoot, 'closed') });
    assert.equal(closed.landed.length, 0);
    let repairs = 0;
    const clash = await runLandTrain([{ ...car, missionCell: 'CELL' }], {
      ...ports, build: async (_m, cars) => ({ commit: null, merged: [], conflicts: cars.map(car => ({ car, why: 'conflict', withMain: true })) }),
      repair: async () => { repairs++; return { requested: true, note: 'owner repair handoff' }; },
    }, trainPolicy, { root: join(ctx.universeRoot, 'clash') });
    assert.equal(clash.landed.length, 0); assert.equal(repairs, 1);
    ctx.recorder.event('preland.recheck-conflict', { checked, repairs });
    return { ok: true };
  },
}];
