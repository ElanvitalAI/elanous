import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SIM_POLICY } from './sim-evidence-policy.js';
import { readSimSummaries, roundSimSummaries } from './sim-evidence-receipts.js';

test('reads each available run once, retries pending summaries and drops removed runs', () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'sim-summaries-'));
  const dir = join(root, 'sim-world');
  const first = '1-aaaaaaaaaaaa-fixture';
  const second = '2-bbbbbbbbbbbb-fixture';
  const pending = '3-cccccccccccc-fixture';
  const policy = { ...DEFAULT_SIM_POLICY, roots: [root] };
  const summary = { scenarios: [], ok: true };
  const path = (runId: string) => join(dir, runId, 'summary.json');
  const write = (runId: string) => {
    fs.mkdirSync(join(dir, runId), { recursive: true });
    fs.writeFileSync(path(runId), JSON.stringify(summary));
  };
  const spy = spyOn(fs, 'readFileSync');
  const reads = () => spy.mock.calls.map(([file]) => file).filter(file => typeof file === 'string' && file.startsWith(dir));
  try {
    write(first);
    const initial = readSimSummaries(policy);
    expect(initial).toEqual([{ runId: first, summary }]);
    expect(reads()).toEqual([path(first)]);
    spy.mockClear();
    expect(readSimSummaries(policy)).toEqual([{ runId: first, summary }]);
    expect(reads()).toEqual([]);

    write(second);
    expect(readSimSummaries(policy)).toEqual(fs.readdirSync(dir).map(runId => ({ runId, summary })));
    expect(reads()).toEqual([path(second)]);

    fs.rmSync(join(dir, first), { recursive: true });
    fs.mkdirSync(join(dir, pending));
    spy.mockClear();
    expect(readSimSummaries(policy)).toEqual([{ runId: second, summary }]);
    expect(reads()).toEqual([path(pending)]);
    write(pending);
    spy.mockClear();
    expect(readSimSummaries(policy)).toEqual(fs.readdirSync(dir).map(runId => ({ runId, summary })));
    expect(reads()).toEqual([path(pending)]);

    write(first);
    spy.mockClear();
    expect(readSimSummaries(policy)).toEqual(fs.readdirSync(dir).map(runId => ({ runId, summary })));
    expect(reads()).toEqual([path(first)]);
  } finally {
    spy.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('round reader lists once until a run or its directory changes, including late results', () => {
  const root = fs.mkdtempSync(join(tmpdir(), 'sim-round-'));
  const dir = join(root, 'sim-world');
  const first = '1-aaaaaaaaaaaa';
  const second = '2-bbbbbbbbbbbb';
  fs.mkdirSync(join(dir, first), { recursive: true });
  fs.writeFileSync(join(dir, first, 'summary.json'), JSON.stringify({ scenarios: [] }));
  const list = spyOn(fs, 'readdirSync');
  try {
    const read = roundSimSummaries({ ...DEFAULT_SIM_POLICY, roots: [root, join(root, 'not-there')] });
    read(); read(); read();
    expect(list.mock.calls.filter(([path]) => path === dir)).toHaveLength(1);
    fs.mkdirSync(join(dir, second));
    expect(read()).toHaveLength(1);
    read(); // a run that has no summary yet does not make every call list again
    expect(list.mock.calls.filter(([path]) => path === dir)).toHaveLength(2);
    fs.writeFileSync(join(dir, second, 'summary.json'), JSON.stringify({ scenarios: [] }));
    expect(read().map(row => row.runId)).toContain(second);
    read();
    expect(list.mock.calls.filter(([path]) => path === dir)).toHaveLength(3);
  } finally { list.mockRestore(); fs.rmSync(root, { recursive: true, force: true }); }
});
