import { expect, test } from 'bun:test';
import { mainWithServerBun } from './main-server-bun.js';

test('a server with another Bun is not asked; a red from the pinned Bun remains red', async () => {
  const asked: string[] = [];
  const check = async (host: string) => {
    asked.push(host);
    return { result: { verdict: 'red' as const, detail: 'failed', measuredHost: host }, run: { rc: 1, out: host } };
  };
  expect(await mainWithServerBun(['old', 'good'], check, async h => h === 'old' ? '1.4.2' : '1.5.0', '1.5.0')).toEqual({ rc: 1, out: 'good' });
  expect(asked).toEqual(['good']);
});

test('unknown runtime or fallback host cannot supply a red', async () => {
  expect(await mainWithServerBun(['h'], async () => ({ result: { verdict: 'red', detail: '', measuredHost: null }, run: { rc: 1, out: '' } }), async () => '1.5.0', '1.5.0')).toBeUndefined();
  expect(await mainWithServerBun(['h'], async host => ({ result: { verdict: 'red', detail: '', measuredHost: host }, run: { rc: 1, out: '' } }), async () => null, '1.5.0')).toBeUndefined();
});

test('a Bun that changed during the check supplies no red, and a server that does not answer is still asked', async () => {
  const seen: Record<string, (string | null)[]> = { moved: ['1.5.0', '1.4.2'], silent: [null, null], good: ['1.5.0', '1.5.0'] }, asked: string[] = [];
  const check = async (host: string) => { asked.push(host); return { result: { verdict: 'red' as const, detail: '', measuredHost: host }, run: { rc: 1, out: host } }; };
  expect(await mainWithServerBun(['moved', 'silent', 'good'], check, async h => seen[h]!.shift()!, '1.5.0')).toEqual({ rc: 1, out: 'good' });
  expect(asked).toEqual(['moved', 'silent', 'good']);
});
