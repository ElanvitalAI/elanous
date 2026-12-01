import { describe, expect, test } from 'bun:test';
import { createShellRegistry } from './registry.js';
import type { ShellHandle } from './types.js';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function fixture(id: string, mode: 'inline' | 'bg' = 'inline') {
  let finish!: (result: any) => void;
  const completed = new Promise<any>(resolve => { finish = resolve; });
  const listeners = new Set<(status: any) => void>();
  const state = { status: mode === 'bg' ? 'backgrounded' : 'running' };
  const h = { id, mode, completed,
    get status() { return state.status; },
    onStatus(listener: (status: any) => void) { listeners.add(listener); return () => listeners.delete(listener); },
    background() { state.status = 'backgrounded'; for (const listener of listeners) listener(state.status); },
    kill() { state.status = 'killed'; for (const listener of listeners) listener(state.status); } } as unknown as ShellHandle;
  return { h, finish: () => finish({ id, status: 'completed', exitCode: 0, stdout: '', stderr: '', elapsed: 0, truncated: false }) };
}
describe('registry capsule clock ownership', () => {
  test('capsule-managed handles do not independently background; standalone still does', async () => {
    const registry = createShellRegistry({ backgroundAfterMs: 10, bgTtlMs: 1000 });
    const managed = fixture('managed'); const standalone = fixture('standalone');
    registry.register(managed.h, { capsuleOwnsBackground: true }); registry.register(standalone.h);
    await delay(40);
    expect(managed.h.status).toBe('running'); expect(standalone.h.status).toBe('backgrounded');
    managed.finish(); standalone.finish(); await delay(1); registry.dispose();
  });
  test('explicit background remains backgrounded independently of capsule ownership', async () => {
    const registry = createShellRegistry({ backgroundAfterMs: 10, bgTtlMs: 1000 });
    const item = fixture('explicit', 'bg'); registry.register(item.h, { capsuleOwnsBackground: true });
    await delay(25); expect(item.h.status).toBe('backgrounded'); item.finish(); await delay(1); registry.dispose();
  });
});
