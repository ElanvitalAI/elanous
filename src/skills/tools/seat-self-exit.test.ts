import { describe, expect, test } from 'bun:test';
import { selfExit } from './seat-self-exit.js';
import { createSeatStopDriver, requestSeatStop, setSeatStopHandler } from '../../tui/seat-stop-port.js';

const closed = '# HANDOFF — TEST\n\n## 마감\n- 작업 종료; 후속 담당 OP.\n';
function fixture(text = closed) {
  let contents = text;
  const calls: string[] = [];
  return { calls, set: (s: string) => { contents = s; }, deps: {
    seat: 'TEST', readHandoff: async () => contents,
    confirm: async () => { calls.push('confirm'); return true; },
    stop: async () => { calls.push('stop'); return 'waiting' as const; },
  } };
}
describe('self exit gate', () => {
  test('closed handoff and explicit approval request turn-boundary quit', async () => {
    const f = fixture(); expect(await selfExit(f.deps)).toEqual({ ok: true, status: 'waiting' }); expect(f.calls).toEqual(['confirm', 'stop']);
  });
  test('missing closure or blank section fails before approval', async () => {
    for (const text of ['', '# HANDOFF\n## 진행 중\n미완료', '# HANDOFF\n## 마감\n\n## 다음\n대기']) {
      const f = fixture(text); expect((await selfExit(f.deps)).ok).toBe(false); expect(f.calls).toEqual([]);
    }
  });
  test('closure must contain a real nonempty handoff line, not a comment or nested heading', async () => {
    for (const text of ['## 마감\n<!-- 대기 -->\n', '## 마감\n### 다음\n작업 중\n', '## 마감\n-   \n']) {
      const f = fixture(text); expect((await selfExit(f.deps)).status).toBe('handoff-not-closed'); expect(f.calls).toEqual([]);
    }
  });
  test('denial and changed handoff do not stop', async () => {
    const denied = fixture(); denied.deps.confirm = async () => false; expect((await selfExit(denied.deps)).ok).toBe(false); expect(denied.calls).not.toContain('stop');
    const changed = fixture(); changed.deps.confirm = async () => { changed.set(closed + 'changed'); return true; }; expect((await selfExit(changed.deps)).ok).toBe(false); expect(changed.calls).not.toContain('stop');
  });
  test('stop refusal is not success', async () => {
    const f = fixture(); const out = await selfExit({ ...f.deps, stop: async () => 'no-tui' }); expect(out.ok).toBe(false);
  });
  test('approved request reaches the real port and waits for the simulated turn boundary', async () => {
    let busy = true; const events: string[] = [];
    const driver = createSeatStopDriver({ busy: () => busy, control: {
      request: async (mode, isBusy) => { events.push(`${mode}:${isBusy}`); return 'waiting'; },
      turnEnded: async () => { events.push('turn-ended'); },
    } });
    const unregister = setSeatStopHandler(req => driver.request(req));
    try {
      const f = fixture();
      expect(await selfExit({ ...f.deps, stop: () => requestSeatStop({ requestId: 'test', mode: 'quit' }) })).toEqual({ ok: true, status: 'waiting' });
      await driver.turnEnded(); expect(events).toEqual(['quit:true']);
      busy = false; await driver.turnEnded(); expect(events).toEqual(['quit:true', 'turn-ended']);
    } finally { unregister(); }
  });
  test('isolated process checkpoints and exits only at the real control turn boundary', async () => {
    const child = Bun.spawn([process.execPath, new URL('./seat-self-exit-child.fixture.ts', import.meta.url).pathname], { stdout: 'pipe', stderr: 'pipe' });
    const output = await new Response(child.stdout).text();
    const error = await new Response(child.stderr).text();
    expect({ code: await child.exited, output, error }).toEqual({ code: 0, output: 'waiting\ncheckpoint:quit\nexit\n', error: '' });
  });
  test('read error fails closed', async () => {
    const f = fixture(); const out = await selfExit({ ...f.deps, readHandoff: async () => { throw Error('missing'); } }); expect(out.ok).toBe(false); expect(f.calls).toEqual([]);
  });
});
