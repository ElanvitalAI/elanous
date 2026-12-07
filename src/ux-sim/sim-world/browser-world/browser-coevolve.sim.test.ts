import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCopilotEvents } from '../../../copilot/events.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('BROWSER-COEVOLVE recalls a read, self-builds a repair, and shows the Learned timeline', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const runDir = mkdtempSync(join(scratch, 'browser-coevolve-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'browser-world', only: 'BROWSER-COEVOLVE', runDir, seed: 1, engine: 'legacy',
      packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser-world/browser-coevolve.json'),
    });
    expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    const events = readFileSync(join(runDir, 'BROWSER-COEVOLVE', 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { kind: string; data: Record<string, string> });
    const seen = (kind: string) => events.filter(event => event.kind === kind).map(event => event.data);
    const timeline = seen('browser.learned');
    expect(timeline.map(row => [row.label, row.text])).toEqual([
      ['Fact learned', 'April orders are available under /orders/april.'],
      ['Action failed', 'Unknown orders page'],
      ['Action failed', 'No match for #export-orders. Available download control: #download-orders'],
      ['Fix installed', 'Installed verified selector #download-orders'],
      ['Action succeeded', 'Downloaded April orders'],
      ['Action failed', 'Unknown orders page'],
    ]);
    expect(timeline.map(row => row.at)).toEqual([
      '2026-12-07T00:00:01.000Z', '2026-12-07T00:00:02.000Z',
      '2026-12-07T00:00:04.000Z', '2026-12-07T00:00:06.000Z',
      '2026-12-07T00:00:08.000Z', '2026-12-07T00:00:09.000Z',
    ]);
    expect(seen('elan.fact-used').map(({ run, goal, source, url }) => [run, goal, source, url])).toEqual([
      ['first', 'Download the April orders', 'https://orders.example.test/help', 'https://orders.example.test/orders/april'],
      ['next', 'Download the April orders', 'https://orders.example.test/help', 'https://orders.example.test/orders/april'],
    ]);
    expect(seen('browser.cell-opened')).toEqual([
      { cell: 'SIM-BROWSER-COEVOLVE-REPAIR', run: 'first', at: '2026-12-07T00:00:05.000Z' },
    ]);
    const cell = seen('browser.cell-opened')[0]!.cell!;
    expect(timeline[3]?.cell).toBe(cell);
    const build = readCopilotEvents(join(runDir, '.universe', 'BROWSER-COEVOLVE', 'copilot', cell, 'events.jsonl'));
    expect(build.filter(event => event.type === 'artifact-landed').map(event => event.artifact.path)).toEqual(['selector.txt']);
    expect(build.filter(event => event.type === 'verify').map(event => event.pass)).toEqual([true]);
    const [success] = seen('tab.action-succeeded');
    expect(success?.run).toBe('next');
    const otherFailures = seen('tab.action-failed').filter(event => event.run.startsWith('other-'));
    expect(otherFailures.map(event => event.run)).toEqual(['other-before', 'other-after']);
    const [before, after] = otherFailures;
    expect(after?.url).toBe(before?.url);
    expect(after?.selector).toBe(before?.selector);
    expect(after?.selector).toBe('#export-orders');
    expect(new URL(after!.url).origin).not.toBe(new URL(success!.url).origin);
    expect(new URL(after!.url).pathname).toBe(new URL(success!.url).pathname);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
