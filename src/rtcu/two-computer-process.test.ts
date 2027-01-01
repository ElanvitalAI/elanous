import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

test('independent processes cannot reuse a pending or interrupted two-computer approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'two-computer-process-'));
  try {
    const ctx = { sessionId: 'one', isLocalDesktop: true, isOperator: true };
    const params = { app: 'Excel', say: '윈도우에서 엑셀 정리하고 맥 키노트에 넣어줘' };
    const service = createScreenEntryService({ platform: () => 'darwin', stateRoot: () => root, stopHand: () => {} });
    const prepared = await service.prepare(ctx, params);
    if (!prepared.ok) throw new Error(prepared.message);
    const script = `
      import { createScreenEntryService } from './src/rtcu/screen-entry.ts';
      const p = JSON.parse(process.env.TEST_TWO_COMPUTER_PAYLOAD);
      const s = createScreenEntryService({ platform: () => 'darwin', stateRoot: () => p.root });
      const result = await s.run(p.ctx, { ...p.params, approvalId: p.id, planHash: p.hash });
      console.log(JSON.stringify(result));
    `;
    const runChild = async () => {
      const child = Bun.spawn({ cmd: [process.execPath, '-e', script], stdout: 'pipe', stderr: 'pipe',
        env: { ...process.env, TEST_TWO_COMPUTER_PAYLOAD: JSON.stringify({ root, ctx, params, id: prepared.approvalId, hash: prepared.planHash }) } });
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(code, stderr).toBe(0);
      return JSON.parse(stdout);
    };
    expect(await Promise.all([runChild(), runChild()])).toEqual([
      { ok: false, reason: 'approval_invalid', message: 'Screen approval is missing or already used.' },
      { ok: false, reason: 'approval_invalid', message: 'Screen approval is missing or already used.' },
    ]);
    await service.stop(ctx);
    expect(await runChild()).toEqual({ ok: false, reason: 'approval_invalid', message: 'Screen approval is missing or already used.' });
    expect(await service.run(ctx, { ...params, approvalId: prepared.approvalId })).toMatchObject({ ok: false, reason: 'approval_invalid' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
