// FED-FACT-RELEASE-KIND (0.4.7 P2) — verifies cell:release vs cell:veto separation,
// zero OP 성과/inbound inflation on 101 board returns, and single-line digest formatting.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifySeatVetoAction,
  formatSeatReleaseDigest,
  loadRubricPolicy,
  recordAction,
  seatAchievement,
} from './actions.js';
import { computeFedKpi } from './kpi.js';
import { readFacts } from './ledger.js';
import { formatSeatVetoSelfReturnDigest, seatVeto, type SeatVetoDeps } from '../seat/seat-veto.js';
import type { ChecklistItem } from '../release-loop/checklist.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const START = new Date(Date.UTC(2026, 10, 27, 2, 0));
const END = new Date(Date.UTC(2026, 10, 27, 3, 0));
const POLICY = loadRubricPolicy();

function makeLedger(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fed-release-kind-'));
  temps.push(dir);
  return join(dir, 'facts.jsonl');
}

describe('FED-FACT-RELEASE-KIND — board returns record cell:release (not cell:veto) + 1-line digest', () => {
  test('classifySeatVetoAction separates board release, steward veto, and reassign', () => {
    expect(classifySeatVetoAction({
      actor: 'OP',
      from: 'OP',
      to: null,
      audit: 'override by HQ:OP: return to board',
    })).toBe('release');

    expect(classifySeatVetoAction({
      actor: 'OP',
      from: 'HAND-01',
      to: null,
      audit: 'override by HQ:OP: board cleanup',
    })).toBe('release');

    expect(classifySeatVetoAction({
      actor: 'TC',
      from: 'HAND-01',
      to: null,
      audit: 'veto by steward:TC: wrong scope',
    })).toBe('veto');

    expect(classifySeatVetoAction({
      actor: 'OP',
      from: 'HAND-01',
      to: 'HAND-02',
      audit: 'override by HQ:OP: P0 rebalance',
    })).toBe('reassign');
  });

  test('11-27 incident replay: 101 OP board returns record cell:release, add 0 to OP 성과 and 0 self-mails, and collapse to 1 digest line', () => {
    const ledgerPath = makeLedger();
    const postedMails: Array<{ from: string; to: string; body: string }> = [];
    const selfReturns: Array<{ cellId: string; version: string; actor: string }> = [];

    const totalReturns = 101; // 출처: FED-FACT-RELEASE-KIND 칸 원문 — 11-27 101칸 반환 사건 재현
    for (let i = 1; i <= totalReturns; i++) {
      const cellId = `RET-${String(i).padStart(3, '0')}`;
      const item: ChecklistItem = { id: cellId, title: cellId, status: 'yellow', owner: 'OP', updatedAt: START.toISOString(), updatedBy: 'OP' };
      const deps: SeatVetoDeps = {
        findCell: (id) => (id === cellId ? { version: '0.4.7', item } : undefined),
        liveStewardScope: () => null,
        federationSeats: () => new Set(['OP', 'TC', 'HAND-01']),
        swapOwner: (_v, _id, input) => ({ outcome: 'swapped', owner: input.to }),
        post: (mail) => {
          postedMails.push({ from: mail.from, to: mail.to, body: mail.body });
          return { id: postedMails.length };
        },
        hq: 'OP',
      };
      const res = seatVeto({ cellId, actor: 'OP', reason: 'return to board' }, deps);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.mailId).toBeNull();
        const kind = classifySeatVetoAction({ actor: 'OP', from: res.from, to: res.to, audit: res.audit });
        expect(kind).toBe('release');
        const ts = new Date(START.getTime() + i * 1000).toISOString();
        expect(recordAction({ kind, by: 'OP', cell: res.cellId, ref: res.version, why: 'return to board', source: 'seat-veto', ts }, ledgerPath)).toBe(true);
        selfReturns.push({ cellId: res.cellId, version: res.version, actor: 'OP' });
      }
    }

    const facts = readFacts({ path: ledgerPath }).facts;
    expect(facts.length).toBe(totalReturns);
    expect(facts.every((f) => f.type === 'cell' && f.state === 'release')).toBe(true);
    expect(postedMails).toEqual([]);

    // OP achievement is NOT inflated by 101 board returns (remains 0 actions, score 1).
    const ach = seatAchievement(facts, 'OP', START, END, POLICY);
    expect(ach).toEqual({ seat: 'OP', actions: 0, perHour: 0, byKind: {}, score: 1 });

    // OP inbound mail KPI stays 0 (no self-mail storm).
    const kpi = computeFedKpi(facts, START, END, 'OP');
    expect(kpi.opInbound).toBe(0);

    // Both digest helpers collapse all 101 releases into a single digest line.
    const factDigest = formatSeatReleaseDigest(facts, 'OP', START, END);
    expect(factDigest).toBe('cell:release digest (OP): 101 returned to board · no self-mail (RET-001, RET-002, RET-003 (+98))');

    const vetoDigest = formatSeatVetoSelfReturnDigest(selfReturns);
    expect(vetoDigest).toBe('[SEAT-RELEASE-DIGEST] OP returned 101 cell(s) to board (0 self-mails): RET-001(0.4.7), RET-002(0.4.7), RET-003(0.4.7) (+98)');
  });

  test('genuine steward cell:veto and cell:reassign continue to score normally alongside cell:release', () => {
    const ledgerPath = makeLedger();
    const ts1 = new Date(START.getTime() + 60_000).toISOString();
    const ts2 = new Date(START.getTime() + 120_000).toISOString();
    const ts3 = new Date(START.getTime() + 180_000).toISOString();

    recordAction({ kind: 'release', by: 'OP', cell: 'C-RET', source: 'seat-veto', ts: ts1 }, ledgerPath);
    recordAction({ kind: 'reassign', by: 'OP', cell: 'C-REASSIGN', to: 'HAND-01', source: 'seat-veto', ts: ts2 }, ledgerPath);
    recordAction({ kind: 'veto', by: 'TC', cell: 'C-VETO', source: 'seat-veto', ts: ts3 }, ledgerPath);

    const facts = readFacts({ path: ledgerPath }).facts;
    expect(seatAchievement(facts, 'OP', START, END, POLICY).byKind).toEqual({ 'cell:reassign': 1 });
    expect(seatAchievement(facts, 'TC', START, END, POLICY).byKind).toEqual({ 'cell:veto': 1 });
    expect(formatSeatReleaseDigest(facts, 'TC', START, END)).toBeNull();
    expect(formatSeatVetoSelfReturnDigest([])).toBeNull();
  });
});
