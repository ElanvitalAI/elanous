import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorldPolicy } from '../browser-world/policy.js';
import { StepLedger } from '../browser-world/receipts.js';
import { linkGraphRun, noteRun, surfaceRows } from './run-surfaces.js';
import { renderRunTrace } from './run-trace.js';

test('browser steps of a graph the request started are listed under the request number', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-surfaces-'));
  const steps = new StepLedger(root, parseWorldPolicy());
  const step = (run: string) => steps.completeRun(run, 'node', 'about:blank');
  step('graph-1'); step('graph-of-another');
  noteRun(root, { run: 'request-1', surface: 'watch', what: 'asked' });
  const surfaces = () => surfaceRows(root, 'request-1').map(row => row.surface).sort();
  expect(surfaces()).toEqual(['watch']);
  noteRun(root, { run: 'graph-1', surface: 'screen', what: 'done', part: 'screen-node' });
  expect(surfaceRows(root, 'graph-1').map(row => row.surface)).toEqual(['browser', 'screen']);
  expect(linkGraphRun(root, 'request-1', 'graph-1')).toBe(true);
  linkGraphRun(root, 'request-1', 'graph-1');
  expect(surfaces()).toEqual(['browser', 'screen', 'watch']);
  expect(surfaceRows(root, 'request-1').every(row => row.run === 'request-1')).toBe(true);
  expect(linkGraphRun(root, 'request-1', '../x')).toBe(false);
});

test('trace leaves an unlinked surface under its own run number', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-surface-trace-'));
  const at = (second: number) => () => new Date(`2026-12-31T00:00:0${second}.000Z`);
  noteRun(root, { run: 'request-1', surface: 'chat', what: 'asked' }, at(1));
  noteRun(root, { run: 'other-run', surface: 'design', what: 'matches' }, at(2));
  noteRun(root, { run: 'request-1', surface: 'screen', what: 'done' }, at(3));

  const trace = () => renderRunTrace('request-1', join(root, 'rtcu'));
  expect(trace()).toBe([
    'Run request-1',
    'Took part: chat 1 · screen 1',
    '- 2026-12-31T00:00:01.000Z chat · asked',
    '- 2026-12-31T00:00:03.000Z screen · done',
  ].join('\n'));
  expect(renderRunTrace('other-run', join(root, 'rtcu'))).toContain('design · matches');

  expect(linkGraphRun(root, 'request-1', 'other-run', at(4))).toBe(true);
  expect(trace()).toBe([
    'Run request-1',
    'Took part: chat 1 · screen 1 · design 1',
    '- 2026-12-31T00:00:01.000Z chat · asked',
    '- 2026-12-31T00:00:02.000Z design · matches',
    '- 2026-12-31T00:00:03.000Z screen · done',
  ].join('\n'));
});
