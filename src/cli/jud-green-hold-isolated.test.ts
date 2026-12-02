import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { listChecklist, setItem } from '../release-loop/checklist.js';
import { addHold, readHoldEvents, readHolds } from '../hold-ledger/hold-ledger.js';
import { readJudHold } from './land-graph-cli.js';

// Isolated store/decision contract only; this does not authenticate a server identity.
test('J6: JUD green audit, unrelated case HOLD and veto remain intact', () => {
  const root = mkdtempSync(join(tmpdir(), 'jud-j6-'));
  const conf = join(root, 'config');
  const review = join(root, 'review');
  const version = '9.9.8';
  const head = 'c'.repeat(40);
  const now = new Date('2026-11-27T00:44:00.000Z');
  mkdirSync(join(conf, 'release', version), { recursive: true });
  mkdirSync(review);
  writeFileSync(join(conf, 'release', version, 'checklist.json'), JSON.stringify({
    version, released: '9.9.7', dev: '9.9.9-dev.1', history: [],
    items: ['CLEAR', 'HELD', 'DENIED'].map(id => ({ id, title: id, status: 'yellow', owner: 'OP', updatedAt: now.toISOString(), updatedBy: 'OP' })),
  }));
  setElanousConfigDir(conf);
  try {
    listChecklist(version);
    addHold(root, { owner: 'JUD', cells: ['HELD'], reason: 'case-specific security finding', unlock: 'JUD reviews evidence', by: 'JUD' }, { now, fact: null });
    writeFileSync(join(review, `hold-42-${head.slice(0, 12)}.json`), JSON.stringify({ verdict: 'HOLD', reviewer: 'JUD', headCommit: head, mustFix: ['case finding'] }));
    setItem(version, 'CLEAR', { status: 'green' }, 'JUD');
    expect(() => setItem(version, 'DENIED', { status: 'green' }, 'HAND-TUI-D')).toThrow('judge-only');
    const checklist = listChecklist(version);
    expect(checklist.items.find(x => x.id === 'CLEAR')).toMatchObject({ status: 'green', updatedBy: 'JUD' });
    expect(checklist.history.find(x => x.id === 'CLEAR' && x.field === 'status')).toMatchObject({ by: 'JUD', from: 'yellow', to: 'green' });
    expect(checklist.items.find(x => x.id === 'DENIED')).toMatchObject({ status: 'yellow', updatedBy: 'OP' });
    expect(checklist.items.find(x => x.id === 'HELD')).toMatchObject({ status: 'yellow' });
    expect(readHolds(root, now)[0]).toMatchObject({ owner: 'JUD', cells: ['HELD'], state: 'active' });
    expect(readHoldEvents(root).map(e => [e.op, e.by])).toEqual([['add', 'JUD']]);
    expect(readJudHold(review, 42, head)).toEqual({ by: 'JUD', reason: `HOLD verdict hold-42-${head.slice(0, 12)} · case finding` });
  } finally {
    resetElanousConfigDir();
  }
});
