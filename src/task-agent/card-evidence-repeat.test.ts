import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { sceneChildTestEnv } from '../ux-sim/simkit/scene-child-test.js';

test('default ledger evidence test survives a stale earlier run and repeated processes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'card-evidence-repeat-'));
  const ledger = join(root, 'run-ledger');
  const stale = join(ledger, 'run-0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee-wiring-default.jsonl');
  const line = JSON.stringify({ runId: 'run-0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee-wiring-default', event: 'live-verified', timestamp: '2026-10-07T01:00:00.000Z', data: { pr: 91, ref: 'ran it', ok: true, card: 'ta-wire-default' } }) + '\n';
  mkdirSync(ledger, { recursive: true });
  writeFileSync(stale, line);
  const run = async () => {
    const child = Bun.spawn([process.execPath, 'test', 'src/task-agent/card-evidence.test.ts', '-t', 'TA-WIRING-CHECK ⑤b'], {
      env: { ...sceneChildTestEnv(), TMPDIR: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, output: stdout + stderr }).toMatchObject({ code: 0, output: expect.stringContaining('1 pass') });
  };
  try {
    await run();
    await run();
    await Promise.all([run(), run()]);
    // An interrupted earlier run remains intact; completed runs leave no ledger of their own.
    expect(readdirSync(ledger)).toEqual([basename(stale)]);
    expect(readFileSync(stale, 'utf8')).toBe(line);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
