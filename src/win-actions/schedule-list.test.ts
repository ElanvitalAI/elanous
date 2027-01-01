import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { discover, runAction } from './run.js';

test('schedule.remove requires approval and dispatches only its fixed action', async () => {
  const root = process.cwd();
  const name = 'Weekly report';
  let calls = 0;
  const spawn = (_file: string, args: string[], env: NodeJS.ProcessEnv, input: string) => {
    calls++;
    expect(env.ELANOUS_WIN_ACTION).toBe('schedule.remove');
    expect(args).not.toContain(name);
    expect(JSON.parse(input)).toEqual({ name });
    return { status: 0, stdout: JSON.stringify({ ok: true, result: { name, removed: true } }) };
  };
  const denied = await runAction('schedule.remove', { name }, { root, spawn, log: () => {} });
  expect(denied).toMatchObject({ ok: false, approvalRequired: true, input: { name } });
  expect(calls).toBe(0);
  const approved = await runAction('schedule.remove', { name }, { root, spawn, yes: true, log: () => {} });
  expect(approved.ok).toBe(true);
  expect(calls).toBe(1);
});

test('schedule.list is discoverable and sends JSON to the scheduler script through stdin', async () => {
  const root = process.cwd();
  const action = discover(root).actions.find(a => a.name === 'schedule.list');
  expect(action?.kind).toBe('read');
  expect(action?.run.ps).toBe('scripts/win-actions/schedule.ps1');
  let calls = 0;
  const result = await runAction('schedule.list', {}, {
    root,
    log: () => {},
    spawn: (_file, args, _env, input) => {
      calls++;
      expect(args).toContain(join(root, 'scripts/win-actions/schedule.ps1'));
      expect(input).toBe('{}');
      return { status: 0, stdout: '{"ok":true,"result":[{"name":"Monday","lastResult":"running"}]}' };
    },
  });
  expect(calls).toBe(1);
  expect(result.ok).toBe(true);
  expect(result.result).toEqual({ ok: true, result: [{ name: 'Monday', lastResult: 'running' }] });
});

test('schedule.list propagates a scheduler failure instead of reporting success', async () => {
  const result = await runAction('schedule.list', {}, {
    root: process.cwd(),
    log: () => {},
    spawn: () => ({ status: 0, stdout: '{"ok":false,"error":{"code":"schedule_list_failed","message":"access denied"}}' }),
  });
  expect(result.ok).toBe(false);
  expect(result.result).toEqual({ ok: false, error: { code: 'schedule_list_failed', message: 'access denied' } });
});
