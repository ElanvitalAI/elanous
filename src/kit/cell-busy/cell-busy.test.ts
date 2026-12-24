// FLEET-SKIP-CLAIMED-CELLS — the one «is this cell already being built?» reader. Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, claimItem, listChecklist } from '../../release-loop/checklist.js';
import { extractOpenPrCellIds } from '../supply-watermark/index.js';
import {
  cellBusyWhy, claimsFromHistory, conductorGoalPrsInFlight, conductorGoalsInFlight, evidencePrNumbers, liveClaimUntil, loadCellBusyPolicy, openPrCellMap, parseCellBusyPolicy, prCellIds, titleHeadCells,
} from './index.js';

const policy = loadCellBusyPolicy();
// 12-13 10:11 KST — the capsule placement minute of the live duplicate
const NOW = Date.parse('2026-12-13T01:11:00.000Z');
const dirs: string[] = [];
const env = process.env.ELANOUS_TRACK;
afterEach(() => {
  resetElanousConfigDir();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (env === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = env;
});

describe('policy', () => {
  test('the shipped policy reads · bad values are refused', () => {
    // 출처: graphs/policies/cell-busy.yaml — claim_expire_min 180 · open_pr_stale_min 1440
    expect([policy.claimExpireMin, policy.openPrStaleMin, policy.evidencePr, policy.ignoreClaimant, policy.exemptCells?.source]).toEqual([180, 1440, true, null, '^(LAND-REPAIR-|MAIN-RED-)']);
    expect(() => parseCellBusyPolicy({ claim_expire_min: 0 })).toThrow('claim_expire_min');
    expect(() => parseCellBusyPolicy({ claim_expire_min: 5, open_pr_stale_min: -1 })).toThrow('open_pr_stale_min');
  });
});

describe('open PRs naming a cell', () => {
  test('title head form · several head ids · (CELL) suffix · body 칸: line · prose is not an id', () => {
    expect(titleHeadCells('[OP] BRAIN-OWNER-MIRROR-MISSING-FILE — mirror the owner file')).toEqual(['BRAIN-OWNER-MIRROR-MISSING-FILE']);
    expect(titleHeadCells('[OP] [P0] ENT-APP-SHARE-DAEMON-WIRE · ENT-DAEMON-ENTERPRISE-DBPATH — one PR')).toEqual(['ENT-APP-SHARE-DAEMON-WIRE', 'ENT-DAEMON-ENTERPRISE-DBPATH']);
    expect(titleHeadCells('[OP] INSTALLER-BUN-PIN-MATCH-2: pin the archive version (0.4.14 (#45939)')).toEqual(['INSTALLER-BUN-PIN-MATCH-2']);
    expect(titleHeadCells('칸: WORK-NEXT-SEES-CONDUCTOR-ROWS — read the ledger')).toEqual(['WORK-NEXT-SEES-CONDUCTOR-ROWS']);
    expect(titleHeadCells('[TC] Fix the P0 reader')).toEqual([]);
    expect([...prCellIds({ title: '[TC] tidy the reader (OPEN-PR-CELL-DETECT-TITLE-PREFIX)', body: '요약\n- 칸: `FLEET-SKIP-CLAIMED-CELLS` · `WORK-NEXT-SEES-CONDUCTOR-ROWS` (닫음)\n' })].sort())
      .toEqual(['FLEET-SKIP-CLAIMED-CELLS', 'OPEN-PR-CELL-DETECT-TITLE-PREFIX', 'WORK-NEXT-SEES-CONDUCTOR-ROWS']);
  });

  test('closed / merged PRs hold nothing · a stale open PR (past open_pr_stale_min) holds nothing', () => {
    const map = openPrCellMap([
      { number: 1, title: '[OP] CELL-A — x', state: 'OPEN', updatedAt: '2026-12-13T01:00:00.000Z' },
      { number: 2, title: '[OP] CELL-B — x', state: 'MERGED' },
      // 출처: graphs/policies/cell-busy.yaml open_pr_stale_min 1440 — touched 2 days before NOW
      { number: 3, title: '[OP] CELL-C — x', state: 'OPEN', updatedAt: '2026-12-11T01:00:00.000Z' },
    ], NOW, policy);
    expect(Object.fromEntries(map)).toEqual({ 'CELL-A': [1] });
  });

  test('OPEN-PR-CELL-DETECT-TITLE-PREFIX: the supply watermark reader now sees the head form', () => {
    expect([...extractOpenPrCellIds([{ number: 7, title: '[OP] ENT-APP-SHARE-DAEMON-WIRE · ENT-DAEMON-ENTERPRISE-DBPATH — wire', state: 'OPEN' }])].sort())
      .toEqual(['ENT-APP-SHARE-DAEMON-WIRE', 'ENT-DAEMON-ENTERPRISE-DBPATH']);
  });

  test('evidence pr:N and a leading #N line', () => {
    expect(evidencePrNumbers('pr:45931\nmerge:c46f9f750fe (#45935) · #45931 중복으로 닫음')).toEqual([45931]);
    expect(evidencePrNumbers('#45940 @d9d7505d(OP · D2·D3 한 PR)')).toEqual([45940]);
    expect(evidencePrNumbers(null)).toEqual([]);
  });

  test('CELL-PR-LINK-READ-BY-ASSIGN-REST-SHARED-LOOKUP: a branch names a cell (upper-case ids · capsule segments are not ids)', () => {
    expect([...prCellIds({ branch: 'HAND-03/cell-pr-link-rest', title: '[TC] tidy the reader', state: 'OPEN' })]).toContain('CELL-PR-LINK-REST');
    expect([...prCellIds({ branch: 'tc-h1/fail-struct-3757', title: 'fix', state: 'OPEN' })]).toContain('FAIL-STRUCT-3757');
    expect([...prCellIds({ branch: 'capsule/60f2425f-7691-4c47-990d-9319cfc3d3e5', title: 'x', state: 'OPEN' })]).toEqual([]);
  });

  test('fleet goal.pr: the conductor row carries its pr — the why string and the shared pr map', () => {
    const ledger = { goals: {
      'G-1': { id: 'CELL-A', version: 'V1', status: 'placed', host: 'h1', pr: 53148 },
      'G-2': { id: 'CELL-B', version: 'V1', status: 'done', pr: 1 },
      'G-3': { id: 'CELL-C', version: 'V1', status: 'placed' },
    } };
    expect(conductorGoalsInFlight(ledger, 'V1').get('CELL-A')).toBe('fleet conductor goal placed on h1 · pr #53148');
    expect(conductorGoalPrsInFlight(ledger, 'V1')).toEqual(new Map([['CELL-A', [53148]]]));
  });
});

describe('the claim ledger', () => {
  test('a seat\'s own claim · a forced assignment count · a hand handing back (to OP by HAND-n) and a release end it', () => {
    const claims = claimsFromHistory([
      { at: '2026-12-13T01:03:00.000Z', by: 'OP', id: 'A', field: 'claim', to: 'OP' },
      { at: '2026-12-13T01:00:00.000Z', by: 'OP', id: 'B', field: 'claim', to: { owner: 'HAND-07', force: true, actor: 'OP', reason: 'r' } },
      { at: '2026-12-13T00:50:00.000Z', by: 'OP', id: 'C', field: 'claim', to: 'OP' },
      { at: '2026-12-13T01:05:00.000Z', by: 'HAND-09', id: 'C', field: 'claim', to: 'OP' },
      { at: '2026-12-13T00:50:00.000Z', by: 'TC', id: 'D', field: 'claim', to: 'TC' },
      { at: '2026-12-13T01:06:00.000Z', by: 'COS', id: 'D', field: 'claim', to: { owner: null, force: true, actor: 'COS', reason: 'auto-answer:A' } },
      { at: '2026-12-13T00:50:00.000Z', by: 'UX', id: 'E', field: 'claim', to: 'UX' },
      { at: '2026-12-13T01:07:00.000Z', by: 'UX', id: 'E', field: 'status', to: 'green' },
    ]);
    expect(Object.fromEntries(claims)).toEqual({
      A: { seat: 'OP', at: '2026-12-13T01:03:00.000Z', by: 'OP' },
      B: { seat: 'HAND-07', at: '2026-12-13T01:00:00.000Z', by: 'OP' },
    });
  });

  test('live until at + claim_expire_min · only while the claimant still owns the cell · the caller\'s own claim never holds it back', () => {
    const claim = { seat: 'OP', at: '2026-12-13T01:03:00.000Z', by: 'OP' };
    expect(liveClaimUntil(claim, 'OP', NOW, policy)).toBe('2026-12-13T04:03:00.000Z');
    expect(liveClaimUntil(claim, 'TC', NOW, policy)).toBeNull();
    // 출처: graphs/policies/cell-busy.yaml claim_expire_min 180 — one minute past the expiry
    expect(liveClaimUntil(claim, 'OP', Date.parse('2026-12-13T04:04:00.000Z'), policy)).toBeNull();
    expect(cellBusyWhy({ id: 'A', owner: 'OP' }, { nowMs: NOW, claims: new Map([['A', claim]]) }, policy)).toBe('claimed by OP at 2026-12-13T01:03:00.000Z (until 2026-12-13T04:03:00.000Z)');
    expect(cellBusyWhy({ id: 'A', owner: 'OP' }, { nowMs: NOW, claims: new Map([['A', claim]]) }, policy, 'OP')).toBeNull();
    expect(cellBusyWhy({ id: 'LAND-REPAIR-45940', evidence: 'pr:45940' }, { nowMs: NOW, openNumbers: new Set([45940]) }, policy)).toBeNull();
  });

  test('the real checklist: `claim --by OP` run as OP writes the row the reader takes', () => {
    const d = mkdtempSync(join(tmpdir(), 'cell-busy-')); dirs.push(d); setElanousConfigDir(d);
    process.env.ELANOUS_TRACK = 'OP';
    addItem('9.9.9', { id: 'SIM-CLAIM-ME', title: 'claim me', owner: 'TC' });
    claimItem('9.9.9', 'SIM-CLAIM-ME', 'OP');
    const list = listChecklist('9.9.9');
    const claim = claimsFromHistory(list.history).get('SIM-CLAIM-ME');
    expect([claim?.seat, claim?.by]).toEqual(['OP', 'OP']);
    const owner = list.items.find(x => x.id === 'SIM-CLAIM-ME')?.owner;
    expect(cellBusyWhy({ id: 'SIM-CLAIM-ME', owner, claim }, { nowMs: Date.parse(claim!.at) + 60_000 }, policy, 'HAND-07')?.startsWith('claimed by OP at ')).toBe(true);
  });
});

test('the conductor ledger: goals in flight on this board hold their cells · a harness ask and a finished goal do not', () => {
  const rows = conductorGoalsInFlight({ goals: {
    A: { id: 'A', version: '0.4.14', status: 'placed', host: 'spot-1', batch: 'fc-1' },
    B: { id: 'B', version: '0.4.14', status: 'verified' },
    C: { id: 'C', version: '0.4.14', status: 'done' },
    D: { id: 'D', version: '0.4.13', status: 'placed' },
    E: { id: 'E', version: '0.4.14', status: 'placed', askRunId: 'run-1' },
  } }, '0.4.14');
  expect(Object.fromEntries(rows)).toEqual({ A: 'fleet conductor goal placed on spot-1 (fc-1)', B: 'fleet conductor goal verified' });
});
