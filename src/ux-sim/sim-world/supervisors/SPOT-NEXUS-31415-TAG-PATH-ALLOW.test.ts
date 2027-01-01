import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('supervisor spot scene exercises allowed and denied Nexus ingress on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'supervisor-spot-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  const sceneId = basename(import.meta.path, '.test.ts');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: sceneId,
      seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', `${sceneId.toLowerCase()}.json`), expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    for (const row of rows) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const calls = events.filter(event => event.kind === 'spot-nexus.ingress').map(event => event.data);
      expect(calls).toContainEqual({ path: '/hq/q?a=side&a=ls&a=--json', peer: '100.64.1.2', status: 200 });
      expect(calls).toContainEqual({ path: '/hq/q/stats', peer: '100.64.1.2', status: 403 });
      expect(calls).toContainEqual({ path: '/v1/elan/remote', peer: '100.64.1.2', status: 200 });
      expect(calls).toContainEqual({ path: '/v1/elan/remote', peer: '100.64.1.2', status: 401 });
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
