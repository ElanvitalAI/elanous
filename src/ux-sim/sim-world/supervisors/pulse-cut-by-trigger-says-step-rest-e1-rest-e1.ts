// Reuse the parent's real watchdog/trigger exercise, and independently pin both outcomes.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { outerPorts } from '../../../kit/homeostasis/live.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { readPulseStep } from '../../../kit/guardian-pulse/pulse-turn.js';
import { exercise } from './pulse-cut-by-trigger-says-step-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-E1',
  title: 'Preserve completed and cut pulse behavior',
  async run(ctx) {
    const ended = await exercise(join(ctx.universeRoot, 'ended'), false);
    const cut = await exercise(join(ctx.universeRoot, 'cut'), true);
    ctx.recorder.event('pulse-cut', { ended, cut });
    if (ended.rows.length !== 0) return { ok: false, diff: `completed pulse recorded a timeout: ${JSON.stringify(ended)}` };
    if (!ended.stop?.includes('SIGTERM')) return { ok: false, diff: `completed pulse trigger did not stop: ${JSON.stringify(ended)}` };
    if (cut.rows.length !== 1) return { ok: false, diff: `cut pulse timeout count: ${JSON.stringify(cut)}` };
    if (cut.rows[0].extra?.step !== 'synthetic-step') return { ok: false, diff: `cut pulse step: ${JSON.stringify(cut)}` };
    if (!cut.stop?.includes('SIGTERM')) return { ok: false, diff: `cut pulse trigger did not stop: ${JSON.stringify(cut)}` };
    return { ok: true };
  },
}, {
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-E1-OUTER-CUT',
  title: 'Guardian pulse retains its step on an outer cut',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'outer-cut');
    const home = join(root, 'loop-agents', 'guardian');
    const old = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      HERDR_ENV: process.env.HERDR_ENV,
      ELANOUS_CAPSULE_PROD_DISPATCH: process.env.ELANOUS_CAPSULE_PROD_DISPATCH,
    };
    let holderPid = 0;
    try {
      mkdirSync(join(root, 'devices'), { recursive: true });
      writeFileSync(join(root, 'devices', 'ssh'), '#!/bin/sh\ntouch "$HOME/device-started"\nwhile :; do sleep 1; done\n', { mode: 0o755 });
      const policy = await setOpsValue({ key: 'guardian-pulse.yaml#pulse_run_max_sec', value: 60, by: 'GUARDIAN', why: 'test universe deadline' }, { stateRoot: root });
      assert.equal(policy.ok, true);
      process.env.HOME = root;
      process.env.PATH = `${join(root, 'devices')}:${old.PATH}`;
      process.env.HERDR_ENV = '';
      delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
      const door = outerPorts(root, {} as never).door(['loop', 'guardian', 'pulse']);
      assert.equal(door.ok, true);
      const shellPid = Number(/spawned pid (\d+)/.exec(door.line)?.[1]);
      assert.ok(shellPid > 0);
      const readyBy = Date.now() + 50000;
      while (Date.now() < readyBy) {
        const holder = readHeldTick(home, Date.now());
        if (holder && readPulseStep(root, holder.pid) === 'census' && existsSync(join(root, 'device-started'))) { holderPid = holder.pid; break; }
        await Bun.sleep(25);
      }
      assert.ok(holderPid, 'pulse reached the hanging device');
      const watchdog = Number(readFileSync(`/proc/${shellPid}/task/${shellPid}/children`, 'utf8').trim().split(/\s+/)[0]);
      assert.ok(watchdog > 0);
      process.kill(watchdog, 'SIGTERM');
      const deadline = Date.now() + 30000;
      const cases = join(home, 'cases.jsonl');
      while (Date.now() < deadline) {
        if (existsSync(cases) && readFileSync(cases, 'utf8').includes('pulse-timeout') && !readHeldTick(home, Date.now())) break;
        await Bun.sleep(50);
      }
      const rows = readFileSync(cases, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.subject === 'pulse-timeout');
      assert.equal(rows.length, 1, 'one timeout record');
      assert.equal(rows[0].extra.step, 'census', 'cut reports the actual step');
      assert.ok(rows[0].extra.elapsedSec < 60, 'outer cut precedes the pulse deadline');
      assert.equal(readHeldTick(home, Date.now()), undefined, 'cut releases the holder');
      ctx.recorder.event('pulse-cut-pinned', { timeoutRecords: rows.length, step: rows[0].extra.step });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      if (holderPid && readHeldTick(home, Date.now())?.pid === holderPid) try { process.kill(holderPid, 'SIGKILL'); } catch { /* already exited */ }
      for (const [key, value] of Object.entries(old)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
