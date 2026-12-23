import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseWorldPolicy } from '../browser-world/policy.js';
import { StepLedger } from '../browser-world/receipts.js';
import { linkGraphRun, noteRun, surfaceRows } from './run-surfaces.js';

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
