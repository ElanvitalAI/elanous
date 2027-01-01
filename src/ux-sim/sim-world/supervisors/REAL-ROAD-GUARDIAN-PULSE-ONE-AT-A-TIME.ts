import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { readPulseStep } from '../../../kit/guardian-pulse/pulse-turn.js';
import { waitWithScene } from '../wait-with-scene.js';

// #57921: exercise the shipped CLI with a controlled remote host device.
export async function concurrentPulse(root: string) {
  mkdirSync(root, { recursive: true });
  const home = join(root, 'loop-agents', 'guardian');
  mkdirSync(join(root, 'devices'), { recursive: true });
  writeFileSync(join(root, 'devices', 'ssh'), `#!/bin/sh\ntouch "$HOME/device-started"\n${waitWithScene('"$HOME/device-release"')}\nexit 1\n`, { mode: 0o755 });
  const env = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test', HOME: root, HERDR_ENV: '', PATH: `${join(root, 'devices')}:${process.env.PATH}` };
  const args = ['loop', 'guardian', 'pulse', '--json'];
  const first = spawnElanousBun(args, { stateDir: root, env, stdout: 'pipe', stderr: 'pipe' });
  let second: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const deadline = Date.now() + 30000;
    let holder: ReturnType<typeof readHeldTick>;
    while (Date.now() < deadline) {
      holder = readHeldTick(home, Date.now());
      if (holder && readPulseStep(root, holder.pid) === 'census' && existsSync(join(root, 'device-started'))) break;
      await Bun.sleep(25);
    }
    assert.ok(holder);
    assert.equal(readPulseStep(root, holder!.pid), 'census');
    assert.equal(existsSync(join(root, 'device-started')), true);
    const started = Date.now();
    second = spawnElanousBun(args, { stateDir: root, env, stdout: 'pipe', stderr: 'pipe' });
    const out = await new Response(second.stdout as ReadableStream).text();
    const code = await second.exited;
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 15000);
    const skipped = JSON.parse(out.trim());
    assert.equal(skipped.skipped, 'tick-running');
    assert.equal(skipped.holder.pid, holder!.pid);
    assert.equal(skipped.holder.startedAt, holder!.startedAt);
    assert.equal(skipped.step, 'census');
    assert.equal(readHeldTick(home, Date.now())?.pid, holder!.pid);
    writeFileSync(join(root, 'device-release'), '');
    const firstCode = await Promise.race([first.exited, Bun.sleep(40000).then(() => -1)]);
    assert.equal(firstCode, 0);
    assert.ok(JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')).at);
  } finally {
    writeFileSync(join(root, 'device-release'), '');
    first.kill('SIGTERM');
    second?.kill('SIGTERM');
    await first.exited;
    rmSync(root, { recursive: true, force: true });
  }
}

export async function cappedPulse(root: string, early = false) {
  const { setOpsValue } = await import('../../../kit/ops-values/live.js');
  const { outerPorts } = await import('../../../kit/homeostasis/live.js');
  mkdirSync(root, { recursive: true });
  const home = join(root, 'loop-agents', 'guardian');
  mkdirSync(join(root, 'devices'), { recursive: true });
  writeFileSync(join(root, 'devices', 'ssh'), '#!/bin/sh\ntouch "$HOME/device-started"\nwhile :; do sleep 1; done\n', { mode: 0o755 });
  const limit = 20;
  const policy = await setOpsValue({ key: 'guardian-pulse.yaml#pulse_run_max_sec', value: limit, by: 'GUARDIAN', why: 'test universe deadline' }, { stateRoot: root });
  assert.equal(policy.ok, true);
  const old = { HOME: process.env.HOME, PATH: process.env.PATH, HERDR_ENV: process.env.HERDR_ENV };
  let holderPid = 0;
  try {
    process.env.HOME = root;
    process.env.PATH = `${join(root, 'devices')}:${old.PATH}`;
    process.env.HERDR_ENV = '';
    const door = outerPorts(root, {} as never).door(['loop', 'guardian', 'pulse']);
    assert.equal(door.ok, true);
    const pid = Number(/spawned pid (\d+)/.exec(door.line)?.[1]);
    assert.ok(pid > 0);
    // Inspect the actual shell command given to the spawned process, not its reported label.
    let cmdline = '';
    const commandReadyBy = Date.now() + 5000;
    while (Date.now() < commandReadyBy) {
      cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
      if (cmdline.includes(`sleep ${limit + 10}`)) break;
      await Bun.sleep(25);
    }
    assert.ok(cmdline.includes(`sleep ${limit + 10}`));
    if (early) {
      const readyBy = Date.now() + 15000;
      while (Date.now() < readyBy) {
        const holder = readHeldTick(home, Date.now());
        if (holder && readPulseStep(root, holder.pid) === 'census' && existsSync(join(root, 'device-started'))) { holderPid = holder.pid; break; }
        await Bun.sleep(25);
      }
      assert.ok(holderPid, 'pulse reached the hanging device');
      // The door's shell has the real watchdog as its direct child.
      const watchdog = Number(readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/)[0]);
      assert.ok(watchdog > 0);
      process.kill(watchdog, 'SIGTERM');
    }
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      const holder = readHeldTick(home, Date.now());
      if (holder) holderPid = holder.pid;
      const cases = join(home, 'cases.jsonl');
      if (existsSync(cases) && readFileSync(cases, 'utf8').includes('pulse-timeout') && !holder) break;
      await Bun.sleep(50);
    }
    const rows = readFileSync(join(home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.subject === 'pulse-timeout');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].extra.step, 'census');
    assert.ok(early ? rows[0].extra.elapsedSec < limit : rows[0].extra.elapsedSec >= limit);
    assert.equal(readHeldTick(home, Date.now()), undefined);
  } finally {
    if (holderPid && readHeldTick(home, Date.now())?.pid === holderPid) try { process.kill(holderPid, 'SIGKILL'); } catch { /* exited */ }
    for (const [key, value] of Object.entries(old)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REAL-ROAD-GUARDIAN-PULSE-ONE-AT-A-TIME', title: 'The real guardian pulse door holds one turn',
  async run(ctx) {
    try {
      await concurrentPulse(join(ctx.universeRoot, 'concurrent'));
      await cappedPulse(join(ctx.universeRoot, 'deadline'));
      await cappedPulse(join(ctx.universeRoot, 'outer-first'), true);
      ctx.recorder.event('guardian-real-road', { concurrent: true, deadline: true, outerFirst: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
