import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) test(`pwa/ONE-LINE-ABOVE-THE-CHAT seed ${seed}`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'one-line-chat-'));
  try {
    const result = await runSimWorlds({ worldId: 'pwa', only: 'ONE-LINE-ABOVE-THE-CHAT', engine: 'legacy', seed, stateRoot, runId: `one-line-${seed}`, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);

test('phone scene does not poison the next chat render', async () => {
  const child = Bun.spawn([process.execPath, 'test', 'src/ux-sim/sim-world/pwa/one-line-above-the-chat.sim.test.ts', 'apps/pwa/src/components/chat/ChatLayout.test.tsx', '-t', 'pwa/ONE-LINE-ABOVE-THE-CHAT seed 1|how full the chat is: one short word'], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect({ exit, output: stdout + stderr }).toMatchObject({ exit: 0 });
  expect(stdout + stderr).toContain('2 pass');
// source: #64592 — the existing scene test uses the same timeout.
}, 30_000);
