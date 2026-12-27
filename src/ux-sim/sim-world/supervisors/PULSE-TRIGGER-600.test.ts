// The shipped guardian trigger graph and pulse CLI, isolated from the host by fake devices.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

export async function triggerCut(root: string): Promise<void> {
  const recipes = Bun.YAML.parse(readFileSync(resolve('graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { timeout_ms: number }>;
  assert.equal(recipes['guardian-pulse']?.timeout_ms, 600000, 'guardian trigger deadline is 600 seconds');
  const devices = join(root, 'devices');
  mkdirSync(devices, { recursive: true });
  // The real census runs git log. Hold only that outside command, not the pulse or the graph clock.
  // Ignore TERM like an unresponsive device so its caller cannot finish before the trigger deadline.
  writeFileSync(join(devices, 'git'), '#!/bin/sh\nif [ "$1" = log ] && [ "$2" = origin/main ] && [ -f "$HOME/hold-census" ]; then\n  touch "$HOME/device-started"\n  trap "" TERM\n  while :; do sleep 1; done\nfi\nexec /usr/bin/git "$@"\n', { mode: 0o755 });
  writeFileSync(join(devices, 'ssh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(root, 'hold-census'), '');
  const env = { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test', HOME: root, HERDR_ENV: '', PATH: `${devices}:${process.env.PATH}` };
  const run = async (args: string[]) => {
    const child = spawnElanousBun(args, { stateDir: root, env, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, exit] = await Promise.all([new Response(child.stdout as ReadableStream).text(), new Response(child.stderr as ReadableStream).text(), child.exited]);
    return { out, err, exit };
  };
  const graph = await run(['graph', 'run', resolve('graphs/triggers/guardian.yaml'), '--json']);
  assert.equal(graph.exit, 1, `timed-out trigger must fail: ${graph.err}`);
  const state = JSON.parse(graph.out.trim());
  const tick = state.nodes.find((node: { nodeId: string }) => node.nodeId === 'tick');
  assert.ok(tick, 'shipped guardian trigger reached the pulse node');
  assert.equal(tick.ok, false, 'trigger pulse node failed rather than reporting success');
  assert.match(String(tick.error), /timed out after 600000 ms/, 'trigger node cut at its real deadline');
  assert.equal(existsSync(join(root, 'device-started')), true, 'real census reached the fake device');
  const rows = readFileSync(join(root, 'loop-agents/guardian/cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.subject === 'pulse-timeout');
  assert.equal(rows.length, 1, 'one timeout row');
  assert.equal(rows[0].extra.step, 'census', 'timeout row names the running step');
  assert.ok(rows[0].extra.elapsedSec >= 590 && rows[0].extra.elapsedSec <= 630, 'timeout row records approximately 600 seconds of running time');
  unlinkSync(join(root, 'hold-census'));
  const pulse = async () => {
    const result = await run(['loop', 'guardian', 'pulse', '--json']);
    assert.equal(result.exit, 0, `next pulse failed: ${result.err}`);
    return JSON.parse(result.out.trim());
  };
  const first = await pulse();
  assert.equal(first.pulseTimeouts.length, 1, 'next pulse reports one timeout');
  assert.equal(first.pulseTimeouts[0].extra.step, 'census', 'report carries the step');
  assert.equal(first.pulseTimeouts[0].extra.elapsedSec, rows[0].extra.elapsedSec, 'report carries recorded elapsed seconds');
  const second = await pulse();
  assert.equal(second.pulseTimeouts?.length ?? 0, 0, 'following pulse does not report it again');
}


test('guardian trigger cuts the real pulse at 600 seconds and the next pulse reports it once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-trigger-600-'));
  try { await triggerCut(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 1000000);
