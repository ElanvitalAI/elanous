import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadElanLedgerPolicy, rxPath } from '../elan-ledger/index.js';
import { readFleetLineFile, writeDspFleetLine } from './fleet-line.js';

test('DSP names only an owed TC prescription with a verified goal on the same board', () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-dsp-line-'));
  try {
    const now = new Date('2026-12-20T00:00:00Z');
    const rx = rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy());
    mkdirSync(dirname(rx), { recursive: true });
    const row = (id: string, actor = 'DSP', status = 'open') => ({ id: `tc:${id}@0.4.20@2026-12-18T00:00:00Z`, actor, status, due: '2026-12-21T00:00:00Z' });
    writeFileSync(rx, [row('YES'), row('WRONG-BOARD'), row('NOT-VERIFIED'), row('CLOSED', 'DSP', 'verified'), row('OTHER', 'OP')].map(value => JSON.stringify(value)).join('\n'));
    const dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {
      YES: { id: 'YES', version: '0.4.20', status: 'verified' },
      'WRONG-BOARD': { id: 'WRONG-BOARD', version: '0.4.21', status: 'verified' },
      'NOT-VERIFIED': { id: 'NOT-VERIFIED', version: '0.4.20', status: 'routed' },
      CLOSED: { id: 'CLOSED', version: '0.4.20', status: 'verified' },
      OTHER: { id: 'OTHER', version: '0.4.20', status: 'verified' },
    }, batches: {}, pregates: {} }));
    writeDspFleetLine(root, now);
    expect(readFleetLineFile(join(root, 'loop-agents/dsp'))?.front.map(f => [f.id, f.rule])).toEqual([['YES', 'relay']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
