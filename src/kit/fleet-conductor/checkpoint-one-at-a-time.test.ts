import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveFetchCheckpointsInLine } from './spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';

test('the copies of each minute are fetched one after another, a failed one lets the next go, and a server going away does not wait', async () => {
  const REPO = resolve(import.meta.dir, '../../..'), root = mkdtempSync(join(tmpdir(), 'ckpt-line-')), seen: string[] = [];
  const ask = { policy: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)), storeAbs: join(root, 'store'), objectsFromAbs: REPO, remoteRepo: '',
    url: (host: string) => { seen.push(`start ${host}`); return join(root, 'no-such-repo'); } };
  try {
    const inLine = ['a', 'b', 'c'].map(host => liveFetchCheckpointsInLine(host, ask, () => false).then(r => { seen.push(`end ${host}`); return r.ok; }));
    const leaving = liveFetchCheckpointsInLine('leaving', ask, () => true);
    expect(seen).toEqual(['start leaving']);
    await leaving;
    expect(await Promise.all(inLine)).toEqual([false, false, false]);
    expect(seen.filter(x => !x.includes('leaving'))).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
