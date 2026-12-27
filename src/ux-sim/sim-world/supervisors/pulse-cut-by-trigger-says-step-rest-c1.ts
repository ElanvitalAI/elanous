// The live trigger runner and guardian CLI, with an isolated hanging SSH device.
// The runner deadline is shortened for the scene; this is not a 600-second elapsed-time test.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { realRunBash } from '../../../graph-runner/runner.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

export async function triggerCut(root: string): Promise<void> {
  const recipes = Bun.YAML.parse(readFileSync(resolve('graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms: number }>;
  assert.equal(recipes['guardian-pulse']?.timeout_ms, 600000, 'guardian trigger deadline is 600 seconds');
  const devices = join(root, 'devices');
  mkdirSync(devices, { recursive: true });
  writeFileSync(join(devices, 'ssh'), '#!/bin/sh\ntouch "$HOME/device-started"\nwhile :; do sleep 1; done\n', { mode: 0o755 });
  const env = { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test', HOME: root, HERDR_ENV: '', PATH: `${devices}:${process.env.PATH}` };
  const cmd = `bun ${JSON.stringify(resolve('bin/elanous.mjs'))} loop guardian pulse --json >/dev/null && echo ok || echo fail`;
  let stopped: unknown;
  try { const result = await realRunBash(() => true)(cmd, { env, timeoutMs: 15000 }); throw new Error(`expected timeout, command returned ${JSON.stringify(result)}`); }
  catch (error) { stopped = error; }
  assert.equal((stopped as { killed?: boolean }).killed, true, `expected runner timeout: ${String(stopped)}`);
  assert.equal(existsSync(join(root, 'device-started')), true, 'real pulse reached fake device');
  const rows = readFileSync(join(root, 'loop-agents/guardian/cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.subject === 'pulse-timeout');
  assert.equal(rows.length, 1, 'one timeout row');
  assert.equal(rows[0].extra.step, 'census', 'timeout row names the running step');
  assert.ok(rows[0].extra.elapsedSec > 0, 'timeout row has positive elapsed seconds');
  writeFileSync(join(devices, 'ssh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const pulse = async () => {
    const child = spawnElanousBun(['loop', 'guardian', 'pulse', '--json'], { stateDir: root, env, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, exit] = await Promise.all([new Response(child.stdout as ReadableStream).text(), new Response(child.stderr as ReadableStream).text(), child.exited]);
    assert.equal(exit, 0, `next pulse failed: ${err}`);
    return JSON.parse(out.trim());
  };
  const first = await pulse();
  assert.equal(first.pulseTimeouts.length, 1, 'next pulse reports one timeout');
  assert.equal(first.pulseTimeouts[0].extra.step, 'census', 'report carries the step');
  assert.equal(first.pulseTimeouts[0].extra.elapsedSec, rows[0].extra.elapsedSec, 'report carries recorded elapsed seconds');
  const second = await pulse();
  assert.equal(second.pulseTimeouts?.length ?? 0, 0, 'following pulse does not report it again');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-C1',
  title: 'Trigger cut reports the guardian pulse step once',
  async run(ctx) {
    await triggerCut(ctx.universeRoot);
    ctx.recorder.event('trigger-cut', { timeoutMs: 15000, configuredTimeoutMs: 600000, measuredAt600Seconds: false });
    return { ok: true };
  },
}];
