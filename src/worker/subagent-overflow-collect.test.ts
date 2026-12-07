// REMOTE-CHILD-TEST-UNIVERSE follow-up — a remote child's output past the cap is a failed run, never a truncated answer.
// Literal expectations (규칙 11).
import { spawn } from 'node:child_process';
import { describe, expect, test } from 'bun:test';
import { collectChild } from './subagent-overflow.js';
import { collectChild as transportCollectChild } from './subagent-overflow-ssh.js';

test('the overflow entry point uses the extracted SSH collector', () => {
  expect(collectChild).toBe(transportCollectChild);
});

// 출처: #42575 — a cap well above the small outputs, a wait no healthy sh needs
const ROOMY = { timeoutMs: 10_000, capBytes: 64 };
// 출처: #42575 — a cap the 4096-byte flood passes four times over
const TIGHT = { timeoutMs: 10_000, capBytes: 1000 };
const sh = (script: string) => spawn('sh', ['-c', script], { stdio: ['pipe', 'pipe', 'pipe'] });

describe('collectChild', () => {
  test('under the cap: code · stdout · stderr as the child wrote them', async () => {
    const r = await collectChild(sh('printf hello; printf oops >&2; exit 3'), null, ROOMY);
    expect(r).toEqual({ code: 3, stdout: 'hello', stderr: 'oops' });
  });
  test('stdin reaches the child', async () => {
    const r = await collectChild(sh('cat'), 'piped', ROOMY);
    expect(r.stdout).toBe('piped');
  });
  test('stdout past the cap rejects — even though the child would exit 0', async () => {
    await expect(collectChild(sh('head -c 4096 /dev/zero | tr "\\0" x; exit 0'), null, TIGHT))
      .rejects.toThrow('child stdout exceeded 1000 bytes — output truncated, run failed');
  });
  test('stderr past the cap rejects too', async () => {
    await expect(collectChild(sh('head -c 4096 /dev/zero | tr "\\0" y >&2; exit 0'), null, TIGHT))
      .rejects.toThrow('child stderr exceeded 1000 bytes — output truncated, run failed');
  });
});

test('a framed launcher can read the cancellation reason on the same SSH stdin', async () => {
  const child = spawn('bash', ['-c', 'IFS= read -r -d "" launcher && exec bash -c "$launcher"'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const abort = new AbortController();
  const completion = collectChild(child, 'IFS= read -r stop && printf "%s" "$stop"', {
    ...ROOMY, controlStdin: true, stop: abort.signal,
  });
  abort.abort('stop this capsule');
  expect(await completion).toEqual({ code: 0, stdout: '"stop this capsule"', stderr: '' });
});
