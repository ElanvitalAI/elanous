import { expect, test } from 'bun:test';
import { coveredLineRead, mayBeCovered } from './covered-line.js';

const ask = { path: 'src/a.ts', solver: 'door', own: '@@ -1 +1 @@\n-a\n+b\n', main: '', solved: '' };

test('a line about rights, money, secrets or deletion is never excused', () => {
  expect(mayBeCovered("if (dir) return name === 'graph-runs' ? [] : files(name);")).toBe(true);
  expect(mayBeCovered('if (!allowed(user)) return deny();')).toBe(false);
  expect(mayBeCovered('if (cost > limit) return;')).toBe(false);
  expect(mayBeCovered('rmSync(dir, { recursive: true });')).toBe(false);
  expect(mayBeCovered('await removeAccount(id);')).toBe(false);
  expect(mayBeCovered('')).toBe(false);
});

test('only one clear COVERS with its reason lets a line go', async () => {
  const read = (text: string) => coveredLineRead(ask, 'b', 'dead', async () => text);
  expect(await read('COVERS the joined condition on line 4')).toEqual({ ok: true, by: 'the joined condition on line 4' });
  expect(await read('MISSING the second name')).toEqual({ ok: false, why: 'the second name' });
  expect((await read('COVERS')).ok).toBe(false);
  expect((await read('I think it is fine')).ok).toBe(false);
  expect((await read('COVERS a\nMISSING b')).ok).toBe(false);
  expect(await coveredLineRead(ask, 'b', 'dead', undefined)).toMatchObject({ ok: false, nobody: true });
  expect(await coveredLineRead(ask, 'b', 'dead', async () => { throw new Error('away'); })).toMatchObject({ ok: false, nobody: true });
});
