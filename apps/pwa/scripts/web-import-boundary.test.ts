import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { inspectWebImportBoundary } from './web-import-boundary';

test('the real web import graph excludes server programs and declares the simulation drivers dependencies', () => {
  expect(inspectWebImportBoundary(resolve(import.meta.dir, '../../..'))).toEqual([]);
});
