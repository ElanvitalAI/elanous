import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('the real matcher preserves cell-line matching in an isolated process', () => {
  const script = `
    const { matchCell } = await import(${JSON.stringify(resolve('src/land-graph/cell-link.ts'))});
    console.log(JSON.stringify(matchCell(
      { number: 8, title: 'hello', body: '칸: CELL-ONE', files: [] },
      [{ id: 'CELL-ONE', status: 'yellow', evidence: '' }],
    )));
  `;
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({ id: 'CELL-ONE', basis: 'cell-line' });
});

test('cell-link loads landed-but-yellow only when needed and preserves results and errors', () => {
  const script = `
    import { mock } from 'bun:test';
    let loads = 0;
    let calls = [];
    mock.module(${JSON.stringify(resolve('src/release-loop/landed-but-yellow.ts'))}, () => {
      loads++;
      return { landedButYellow: (items, prs) => {
        calls.push([items, prs]);
        if (prs[0].title === 'throw') throw new Error('matcher failed');
        return [{ id: 'CELL-ONE', prs: [{ basis: 'cell-line' }] }];
      } };
    });
    const { matchCell } = await import(${JSON.stringify(resolve('src/land-graph/cell-link.ts'))});
    const before = loads;
    const already = matchCell({ number: 7, title: '', files: [] }, [{ id: 'OLD', status: 'green', evidence: '#7' }]);
    const afterAlready = loads;
    const pr = { number: 8, title: 'hello', body: null, files: [] };
    const items = [{ id: 'CELL-ONE', status: 'yellow' }, { id: 'GREEN', status: 'green' }];
    const result = matchCell(pr, items);
    let error;
    try { matchCell({ ...pr, title: 'throw' }, items); } catch (e) { error = e.message; }
    console.log(JSON.stringify({ before, already, afterAlready, loads, result, calls, error }));
  `;
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({
    before: 0,
    already: { id: 'OLD', basis: 'already' },
    afterAlready: 0,
    loads: 1,
    result: { id: 'CELL-ONE', basis: 'cell-line' },
    calls: [
      [[{ id: 'CELL-ONE', status: 'yellow' }], [{ number: 8, title: 'hello', body: '', mergedAt: '' }]],
      [[{ id: 'CELL-ONE', status: 'yellow' }], [{ number: 8, title: 'throw', body: '', mergedAt: '' }]],
    ],
    error: 'matcher failed',
  });
});
