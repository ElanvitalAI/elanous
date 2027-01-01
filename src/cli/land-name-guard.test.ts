import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultLandDeps } from './land-graph-cli.js';
import type { PrInfo } from '../land-graph/land-graph.js';

test('CUSTOMER-NAMES-LAST-GOOD-COPY landing line: with the list gone the live port still holds a listed title, and lets a corrected one go', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-names-'));
  try {
    const land = join(root, 'land-graph'), list = join(land, 'customer-names.txt'), head = 'a'.repeat(40);
    mkdirSync(join(land, 'name-guard'), { recursive: true });
    writeFileSync(join(land, 'name-guard', `1-${head}.json`), '[]'); // the lines are scanned already: no git here
    const deps = defaultLandDeps({ stateRoot: root }), hold = (title: string) => deps.nameGuard!({ number: 1, head, title } as PrInfo);
    writeFileSync(list, 'FictionalZorpli\n');
    expect(hold('Fix the page')).toBeNull();
    rmSync(list);
    expect(hold('Fix FictionalZorpli')).toStartWith('customer-name: title customer #1');
    expect(hold('Fix the page')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
