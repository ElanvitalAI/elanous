import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CAPTURE = import.meta.dir;
const POLLER = 'startFrameLogDiagnosisPoller';

test('removed frame log diagnosis poller has zero occurrences in src', () => {
  const hits: string[] = [];
  for (const name of readdirSync(CAPTURE)) {
    if (!name.endsWith('.ts') || name.includes('.test.') || name.endsWith('.d.ts')) continue;
    const text = readFileSync(join(CAPTURE, name), 'utf8');
    text.split('\n').forEach((line, i) => {
      if (line.includes(POLLER)) hits.push(`src/capture/${name}:${i + 1}`);
    });
  }
  expect(hits).toEqual([]);
  expect(hits.length).toBe(0);
});
