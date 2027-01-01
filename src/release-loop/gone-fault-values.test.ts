import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpsValueStore } from '../kit/ops-values/store.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { loadGonePolicy } from './gone-fault-desk.js';

test('files a round and runs a day come from the operating ledger while a row holds, and from the file otherwise', () => {
  const root = mkdtempSync(join(tmpdir(), 'gone-values-')), file = join(policiesDir(), 'gone-faults.yaml');
  try {
    const shipped = loadGonePolicy(file, root), hour = 3_600_000, now = Date.now(); // not-policy: test clock
    const store = OpsValueStore.open(root)!, set = (key: string, value: number, until: number) =>
      store.set(`gone-faults.yaml#${key}`, value, 'OP', 'a quiet night', new Date(until).toISOString(), new Date(now - 2 * hour).toISOString());
    set('files_per_round', shipped.filesPerRound + 7, now + hour); set('runs_per_day', shipped.runsPerDay + 100, now + hour); store.close();
    expect(loadGonePolicy(file, root)).toEqual({ ...shipped, filesPerRound: shipped.filesPerRound + 7, runsPerDay: shipped.runsPerDay + 100 });
    const later = OpsValueStore.open(root)!; later.set('gone-faults.yaml#files_per_round', shipped.filesPerRound + 7, 'OP', 'the night is over', new Date(now - hour).toISOString(), new Date(now - 2 * hour).toISOString()); later.close();
    expect(loadGonePolicy(file, root).filesPerRound).toBe(shipped.filesPerRound);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
