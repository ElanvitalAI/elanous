import { strict as assert } from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRepairOwnerPorts } from '../../../land-graph/review-reject-owner-live.js';
import { loadRepairOwnerPolicy, repairOwnerHandlers, type CoreRepair, type OwnerOutcome } from '../../../land-graph/review-reject-owner.js';
import { LAUNCH_VERIFICATION } from '../../../land-graph/repair-launch-verification.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function renewedScene(root: string) {
  const policy = loadRepairOwnerPolicy();
  const children: ChildProcess[] = [];
  try {
    async function exercise(name: string, mode: 'late' | 'dead' | 'live') {
      const dir = join(root, name); mkdirSync(dir, { recursive: true });
      let now = new Date('2026-12-31T00:00:00Z');
      const head = 'a'.repeat(40);
      const repair: CoreRepair = { pr: 123, head, failAt: '2026-12-01T00:00:00Z', reasons: ['core', 'Repair the entry'], info: { number: 123, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair', author: 'sim', files: ['src/sim.ts', 'src/sim.test.ts'], headRef: 'fleet/sim-launch' } };
      const owners: OwnerOutcome[] = [];
      let launches = 0;
      let firstChild: ChildProcess | undefined;
      const tick = async () => {
        const live = liveRepairOwnerPorts({ stateRoot: dir, repoCwd: dir, slug: null, ownDiffId: () => 'b'.repeat(40) });
        const handlers = repairOwnerHandlers({ stateRoot: dir, now: () => now, repairs: () => [repair], owners, ports: {
          ...live, policy: () => policy, cellsOf: () => ['SIM-LAUNCH'], cellStatus: () => 'yellow', liveHolder: () => null,
          launch: (_argv, _goals, log) => {
            launches++;
            writeFileSync(log, '');
            const child = spawn(process.execPath, ['-e', mode === 'dead' && launches === 1 ? '' : 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
            children.push(child); if (!firstChild) firstChild = child;
            return { ok: true, pid: child.pid! };
          },
        } });
        await handlers['review-reject-owner-plan']!({} as never);
        await handlers['review-reject-owner-act']!({} as never);
      };
      await tick();
      const batch = owners.at(-1)!.batch!;
      const batchDir = join(dir, policy.launch.dir, batch);
      const rowPath = join(batchDir, LAUNCH_VERIFICATION);
      const row = () => JSON.parse(readFileSync(rowPath, 'utf8'));
      assert.equal(row().status, 'unconfirmed');
      if (mode === 'dead') {
        if (firstChild!.exitCode === null) await new Promise<void>(resolve => firstChild!.once('exit', () => resolve()));
        await tick(); assert.equal(launches, 1, 'wait before retry');
      }
      if (mode === 'late') {
        writeFileSync(join(batchDir, 'batch.log'), JSON.stringify({ envelopes: [{ state: 'done', summary: 'finished' }] }) + '\n');
        await tick(); assert.equal(row().status, 'confirmed');
        const before = readFileSync(rowPath, 'utf8');
        const mtime = statSync(rowPath).mtimeMs;
        now = new Date(+now + 60_000); await tick();
        assert.equal(readFileSync(rowPath, 'utf8'), before); assert.equal(statSync(rowPath).mtimeMs, mtime);
        assert.equal(launches, 1);
      } else {
        now = new Date(+now + policy.relaunch.refusedAfterMin * 60_000);
        await tick();
        assert.equal(launches, mode === 'dead' ? 2 : 1);
        assert.equal(row().status, 'unconfirmed');
        now = new Date(+now + policy.relaunch.refusedAfterMin * 60_000); await tick();
        assert.equal(launches, mode === 'dead' ? 2 : 1);
      }
      return { launches, status: row().status };
    }
    return { late: await exercise('late', 'late'), dead: await exercise('dead', 'dead'), live: await exercise('live', 'live') };
  } finally {
    for (const child of children) { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ } }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAUNCH-CHECK-ROW-IS-RENEWED', title: 'Late results renew checks and dead launches retry once',
  async run(ctx) {
    try { ctx.recorder.event('launch.renewed', await renewedScene(ctx.universeRoot)); return { ok: true }; }
    catch (e) { return simWorldFailure(String(e), 'Launch renewal or recovery failed'); }
  },
}];
