import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentShadowAgreementSpec } from './agent-yaml.js';
import { loadActualDecisions, parseShadowActionsForTest, shadowAgreementObserve, type ShadowDecisionLlm } from './shadow-agreement-observe.js';

const roots: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'shadow-agreement-')); roots.push(d); return d; };
afterEach(() => { for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });
// The observer is shared. Its fixture survives the TC coordinator's move to live.
const spec: AgentShadowAgreementSpec = {
  targetSeat: 'TC',
  inScopeCategories: ['tech', 'landing', 'repair'],
  outOfScopeOwners: { assign: 'DSP' },
  sources: [
    { kind: 'seat-mail', category: 'tech' },
    { kind: 'land-ledger', category: 'landing' },
    { kind: 'repair-lane', category: 'repair' },
  ],
  minSamples: 30, // Source: #44698, pre-live observer settings used as test input
  agreementMinPct: 90,
  windowH: 24,
  maxPerTick: 10, // Source: #44698, pre-live observer settings used as test input
  minModelIntervalMin: 15, // Source: #44698, pre-live observer settings used as test input
};
function database(): Database {
  const db = new Database(':memory:');
  db.run('CREATE TABLE msg_messages (id INTEGER, created_at TEXT, body TEXT, kind TEXT, intent TEXT, sender TEXT, refs_json TEXT)');
  db.run('INSERT INTO msg_messages VALUES (1, ?, ?, ?, ?, ?, ?)', ['2026-12-01T09:00:00.000Z', '[TC 결정] 기술 설계 검토: 결정: approve\n결론 승인', 'decision', 'decision', 'TC', '[]']);
  db.run('INSERT INTO msg_messages VALUES (2, ?, ?, ?, ?, ?, ?)', ['2026-12-01T09:01:00.000Z', '[TC 결정] LANDING pregate\n결정: wait · 영수 미도착', 'decision', 'decision', 'TC', '[]']);
  db.run('INSERT INTO msg_messages VALUES (3, ?, ?, ?, ?, ?, ?)', ['2026-12-01T09:02:00.000Z', '[TC 배정] HAND-02 배정: claim-for', 'decision', 'decision', 'TC', '[]']);
  db.run('INSERT INTO msg_messages VALUES (4, ?, ?, ?, ?, ?, ?)', ['2026-12-01T09:03:00.000Z', '[TC 결정] unrelated', 'info', 'info', 'TC', '[]']);
  return db;
}

describe('SHADOW-AGREEMENT-OBSERVE', () => {
  test('reads canonical mail + land + repair decisions, excludes DSP-owned assignment, and bounds to window', () => {
    const root = temp(); const db = database();
    const land = join(root, 'ledger.jsonl'); const repair = join(root, 'repair.jsonl');
    writeFileSync(land, [
      JSON.stringify({ at: '2026-12-01T08:00:00.000Z', pr: 10, head: 'a', event: 'decision', action: 'wait', why: 'land readiness' }),
      JSON.stringify({ at: '2026-11-29T08:00:00.000Z', pr: 9, head: 'b', event: 'landed', why: 'outside window' }),
    ].join('\n') + '\n');
    writeFileSync(repair, JSON.stringify({ at: '2026-12-01T08:30:00.000Z', pr: 11, head: 'c', result: 'rework', why: 'semantic conflict' }) + '\n');
    const rows = loadActualDecisions({ stateRoot: root, home: root, targetSeat: 'TC', spec, now: () => new Date('2026-12-01T10:00:00.000Z'), mailDb: db, landLedgerPath: land, repairLanePath: repair });
    expect(rows.find(r => r.id === 'mail:1')?.excerpt).not.toContain('approve');
    expect(rows.find(r => r.id === 'land:10:a:decision:2026-12-01T08:00:00.000Z')?.excerpt).not.toContain('wait');
    expect(rows.map(r => [r.id, r.category, r.actualDecision, r.attributedOwner ?? null])).toEqual([
      ['land:10:a:decision:2026-12-01T08:00:00.000Z', 'landing', 'wait', null],
      ['repair:11:c:rework:2026-12-01T08:30:00.000Z', 'repair', 'rework', null],
      ['mail:1', 'tech', 'approve', null], ['mail:2', 'landing', 'wait', null], ['mail:3', 'assign', 'other', 'DSP'],
    ]);
    db.close();
  });

  test('predicts unseen rows once, excludes DSP from denominator, persists KPI JSON and immutable JSONL', async () => {
    const root = temp(); const db = database();
    writeFileSync(join(root, 'land.jsonl'), JSON.stringify({ at: '2026-12-01T08:00:00.000Z', pr: 10, head: 'a', event: 'decision', action: 'wait', why: 'land readiness' }) + '\n');
    writeFileSync(join(root, 'repair.jsonl'), JSON.stringify({ at: '2026-12-01T08:30:00.000Z', pr: 11, head: 'c', result: 'rework', why: 'semantic conflict' }) + '\n');
    const calls: string[][] = [];
    const llm: ShadowDecisionLlm = { async complete(_system, user) {
      const ids = (JSON.parse(user) as { records: Array<{ id: string }> }).records.map(r => r.id); calls.push(ids);
      return { model: 'test/coordinator', text: JSON.stringify({ decisions: ids.map(id => ({ id, action: id === 'mail:1' || id === 'mail:5' ? 'approve' : id === 'mail:2' || id.startsWith('land:') ? 'wait' : 'rework' })) }) };
    } };
    let currentTime = new Date('2026-12-01T10:00:00.000Z');
    const args = { stateRoot: root, home: join(root, 'home'), targetSeat: 'TC', spec, now: () => currentTime, mailDb: db, landLedgerPath: join(root, 'land.jsonl'), repairLanePath: join(root, 'repair.jsonl'), llm };
    const one = await shadowAgreementObserve(args);
    expect([one.observed, one.report.totalRecords, one.report.inScopeTotal, one.report.matched, one.report.excludedByOwner.DSP, one.report.agreementPct, one.report.goLiveEligible, one.model])
      .toEqual([5, 5, 4, 4, 1, 100, false, 'test/coordinator']);
    expect(calls.length).toBe(1);
    expect(calls[0]).not.toContain('mail:3');
    const stored = JSON.parse(readFileSync(join(root, 'home', 'shadow-agreement.json'), 'utf8')) as { report: { inScopeTotal: number }; observed: number };
    expect([stored.report.inScopeTotal, stored.observed]).toEqual([4, 5]);
    db.run('INSERT INTO msg_messages VALUES (5, ?, ?, ?, ?, ?, ?)', ['2026-12-01T10:01:00.000Z', '[TC 결정] 기술 안전 검토\\n결정: approve', 'decision', 'decision', 'TC', '[]']);
    currentTime = new Date('2026-12-01T10:05:00.000Z');
    const throttled = await shadowAgreementObserve(args);
    expect([throttled.observed, calls.length, throttled.report.inScopeTotal]).toEqual([0, 1, 4]);
    currentTime = new Date('2026-12-01T10:15:00.000Z');
    const resumed = await shadowAgreementObserve(args);
    expect([resumed.observed, calls.length, resumed.report.totalRecords, resumed.report.inScopeTotal, resumed.report.matched, resumed.report.goLiveEligible]).toEqual([1, 2, 6, 5, 5, false]);
    const deduped = await shadowAgreementObserve(args);
    expect([deduped.observed, calls.length, deduped.report.inScopeTotal]).toEqual([0, 2, 5]);
    db.close();
  });

  test('rejects malformed or incomplete prediction batches instead of recording them', () => {
    expect(() => parseShadowActionsForTest('not-json', ['mail:1'])).toThrow('no JSON object');
    expect(() => parseShadowActionsForTest('{"decisions":[{"id":"wrong","action":"approve"}]}', ['mail:1'])).toThrow('returned 0/1');
    expect(() => parseShadowActionsForTest('{"decisions":[{"id":"mail:1","action":"maybe"}]}', ['mail:1'])).toThrow('returned 0/1');
  });
});
