import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue, syncSnapshot, unsetOpsValue } from './door.js';
import { opsNumber, resetOpsValuesMemo } from './reader.js';
import { OpsValueStore } from './store.js';

const key = 'vm-budget.yaml#monthly_cap_krw';

test('money approval is a dedicated CEO line and rejects other locations with audit', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'money-signature-line-'));
  const set = (why: string, by = 'CROWN') => setOpsValue({ key, value: 2800000, by, why }, { stateRoot });
  try {
    syncSnapshot({ stateRoot });
    for (const reason of ['CEO approval', 'Note: CEO «approved»', 'CEO «approved» trailing', 'CEO: «approved»', 'CEO « »']) {
      expect((await set(reason)).ok).toBe(false);
    }
    expect((await set('CEO «approved»', 'OP')).ok).toBe(false);
    expect((await set('a reason\nCEO «approved»\nadditional context', 'DIRECTOR')).ok).toBe(true);
    expect(opsNumber(key, stateRoot)).toBe(2800000);
    expect((await unsetOpsValue(key, 'CROWN', 'context CEO «approved»', { stateRoot })).ok).toBe(false);
    expect(opsNumber(key, stateRoot)).toBe(2800000);
    const store = OpsValueStore.open(stateRoot, { readonly: true })!;
    try {
      expect(store.history(key).map(row => row.type)).toEqual(['rejected', 'set', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
      expect(store.history(key).filter(row => row.type === 'rejected').every(row => row.error?.includes('signature line'))).toBe(true);
    } finally { store.close(); }
  } finally { resetOpsValuesMemo(); rmSync(stateRoot, { recursive: true, force: true }); }
});
