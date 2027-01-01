import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { readHeldTick } from '../../../kit/tick-lock/locked-tick.js';
import { readPulseStep } from '../../../kit/guardian-pulse/pulse-turn.js';
import { waitWithScene } from '../wait-with-scene.js';

// The pulse returns before its detached subs. Their leases and rc files belong
// to this universe; wait for the real children before deleting it.
export async function concurrentPulse(root: string) {
  mkdirSync(root, { recursive: true });
  const home = join(root, 'loop-agents', 'guardian');
  const subs = join(home, 'subs');
  mkdirSync(join(root, 'devices'), { recursive: true });
  writeFileSync(join(root, 'devices', 'ssh'), `#!/bin/sh\ntouch "$HOME/device-started"\n${waitWithScene('"$HOME/device-release"')}\nexit 1\n`, { mode: 0o755 });
  const env = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test', HOME: root, HERDR_ENV: '', PATH: `${join(root, 'devices')}:${process.env.PATH}` };
  const args = ['loop', 'guardian', 'pulse', '--json'];
  const first = spawnElanousBun(args, { stateDir: root, env, stdout: 'pipe', stderr: 'pipe' });
  let second: ReturnType<typeof Bun.spawn> | undefined;
  let third: ReturnType<typeof Bun.spawn> | undefined;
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
    const firstTick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { at?: unknown };
    third = spawnElanousBun(args, { stateDir: root, env, stdout: 'pipe', stderr: 'pipe' });
    const thirdCode = await third.exited;
    assert.equal(thirdCode, 0);
    const nextTick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { at?: unknown };
    assert.ok(nextTick.at);
    assert.notEqual(nextTick.at, firstTick.at);
  } finally {
    writeFileSync(join(root, 'device-release'), '');
    first.kill('SIGTERM');
    second?.kill('SIGTERM');
    third?.kill('SIGTERM');
    await first.exited;
    if (second) await second.exited;
    if (third) await third.exited;
    const deadline = Date.now() + 40000;
    let names: string[];
    try { names = readdirSync(subs); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      names = [];
    }
    const leases = names.filter(name => name.endsWith('.json')).map(name => {
      const lease = JSON.parse(readFileSync(join(subs, name), 'utf8')) as { line?: unknown; agent?: unknown };
      if (typeof lease.line !== 'string' || `${lease.line}.json` !== name || typeof lease.agent !== 'string') throw new Error(`invalid guardian lease: ${name}`);
      return { line: lease.line, agent: lease.agent };
    });
    while (leases.some(lease => !existsSync(join(subs, `${lease.line}.rc`))) && Date.now() < deadline) await Bun.sleep(50);
    const pending = leases.filter(lease => !existsSync(join(subs, `${lease.line}.rc`)));
    if (pending.length) throw new Error(`guardian subagents did not exit: ${pending.map(lease => lease.agent).join(', ')}`);
    rmSync(root, { recursive: true, force: true });
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-GUARDIAN-PULSE-ONE-AT-A-TIME',
  title: 'The shipped guardian pulse names its active holder',
  async run(ctx) {
    try {
      await concurrentPulse(join(ctx.universeRoot, 'pulse-road'));
      ctx.recorder.event('guardian-pulse-real-road', { completed: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
