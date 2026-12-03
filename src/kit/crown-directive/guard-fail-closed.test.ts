import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { directiveCardOf, directiveCardsPath, liveDirectiveRefusal, loadCrownDirectivePolicy } from './index.js';

describe('live crown guard unavailable state', () => {
  test('fresh missing ledger permits; torn and invalid rows refuse; expired card permits', () => {
    const root = mkdtempSync(join(tmpdir(), 'crown-guard-'));
    const path = directiveCardsPath(root);
    const query = { seat: 'MK', cellId: 'INFRA-1', action: 'assign' };
    const deps = { stateRoot: root, seatState: root, now: new Date('2026-11-29T00:00:00Z') };
    try {
      expect(liveDirectiveRefusal(query, deps)).toBeNull();
      mkdirSync(dirname(path), { recursive: true });
      const card = directiveCardOf({ source: 'decision:1', quote: 'MK documents only', scope: 'MK', recordedAt: '2026-11-28T00:00:00Z', shape: { seats: ['MK'], only: ['DOC-*'], never: [], until: '2026-11-30T00:00:00Z' } }, loadCrownDirectivePolicy());
      writeFileSync(path, JSON.stringify(card) + '\n');
      expect(liveDirectiveRefusal(query, deps)).toContain('허용 칸');
      writeFileSync(path, JSON.stringify(card) + '\n{"id":');
      expect(liveDirectiveRefusal(query, deps)).toContain('대조 불가');
      writeFileSync(path, JSON.stringify({ ...card, expiresAt: 'not-a-date' }) + '\n');
      expect(liveDirectiveRefusal(query, deps)).toContain('대조 불가');
      writeFileSync(path, JSON.stringify({ ...card, expiresAt: '2026-11-28T01:00:00Z' }) + '\n');
      expect(liveDirectiveRefusal(query, deps)).toBeNull();
      rmSync(path);
      mkdirSync(path);
      expect(liveDirectiveRefusal(query, deps)).toContain('대조 불가');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
