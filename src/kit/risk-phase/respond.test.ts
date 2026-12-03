// RISK-REPORT-RESPONDERS — focused tests of the pure respond plan. Expected values are independent literals.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseRiskPolicy, type RiskRow } from './index.js';
import { planRiskReportAnswer, RISK_REPORT_OWN_ADDRESS } from './respond.js';

const REPO = join(import.meta.dir, '../../..');
const policy = parseRiskPolicy(parseYaml(readFileSync(join(REPO, 'graphs/policies/risk-phase.yaml'), 'utf8')));

const openRow = (phase: string, at: string): RiskRow => ({ v: 1, type: 'open', phase, at, by: 'COS', incident: 'kpi-drop:x', incidentAt: at, why: 'w' });
const requestedRow = (phase: string, at: string, deadlineAt: string): RiskRow =>
  ({ v: 1, type: 'requested', phase, at, by: 'COS', deadlineAt, mails: Object.fromEntries(policy.report.respondents.map(r => [r, 1])) });
const reportRow = (phase: string, at: string, from: string): RiskRow =>
  ({ v: 1, type: 'report', phase, at, by: from, from, kpi: 'k', blocked: '', decision: '', via: 'cli' });

test('every risk-phase respondent has a RISK_REPORT_OWN_ADDRESS entry that is itself a respondent', () => {
  for (const [agentId, addr] of Object.entries(RISK_REPORT_OWN_ADDRESS)) {
    expect(policy.report.respondents.includes(addr)).toBe(true);
    expect(typeof agentId).toBe('string');
  }
  expect(Object.keys(RISK_REPORT_OWN_ADDRESS).sort()).toEqual(['brd', 'dsp', 'guardian', 'judge-butler', 'release-rocket', 'tc-super-agent', 'train-manager']);
});

test('happy path: an unanswered request for this seat in the active phase → a 3-line answer', () => {
  const rows: RiskRow[] = [openRow('risk-a', '2026-12-03T10:00:00.000Z'), requestedRow('risk-a', '2026-12-03T10:00:00.000Z', '2026-12-03T10:10:00.000Z')];
  const plan = planRiskReportAnswer({ policy, rows, ownAddress: 'DSP' });
  expect(plan.act).toBe(true);
  expect(plan.phase).toBe('risk-a');
  expect(plan.kpi).toBe('정상 운영');
  expect(plan.blocked).toBe('없음');
  expect(plan.decision).toBe('없음');
});

test('happy path with a cheap KPI line and an open ✋ note: both ride the answer', () => {
  const rows: RiskRow[] = [openRow('risk-a', '2026-12-03T10:00:00.000Z'), requestedRow('risk-a', '2026-12-03T10:00:00.000Z', '2026-12-03T10:10:00.000Z')];
  const plan = planRiskReportAnswer({ policy, rows, ownAddress: 'GUARDIAN', kpiLine: 'host_load_per_cpu 0.4', openHandNote: 'land-ratchet' });
  expect(plan.act).toBe(true);
  expect(plan.kpi).toBe('host_load_per_cpu 0.4');
  expect(plan.blocked).toBe('land-ratchet');
  expect(plan.decision).toBe('없음');
});

test('already answered: this seat already has a report row in the phase → no-op', () => {
  const rows: RiskRow[] = [openRow('risk-a', '2026-12-03T10:00:00.000Z'), requestedRow('risk-a', '2026-12-03T10:00:00.000Z', '2026-12-03T10:10:00.000Z'),
    reportRow('risk-a', '2026-12-03T10:01:00.000Z', 'DSP')];
  const plan = planRiskReportAnswer({ policy, rows, ownAddress: 'DSP' });
  expect(plan.act).toBe(false);
  expect(plan.why).toBe('이미 답함');
});

test('no active phase: nothing open at all → no-op', () => {
  const plan = planRiskReportAnswer({ policy, rows: [], ownAddress: 'TRAIN-MANAGER' });
  expect(plan.act).toBe(false);
  expect(plan.why).toBe('위험 국면 없음');
});

test('phase open but the report was never requested yet (snapshot still in flight) → no-op', () => {
  const rows: RiskRow[] = [openRow('risk-a', '2026-12-03T10:00:00.000Z')];
  const plan = planRiskReportAnswer({ policy, rows, ownAddress: 'BRD' });
  expect(plan.act).toBe(false);
  expect(plan.why).toBe('보고 요청 전');
});

test('a seat not in the respondent list never answers on behalf of another seat', () => {
  const rows: RiskRow[] = [openRow('risk-a', '2026-12-03T10:00:00.000Z'), requestedRow('risk-a', '2026-12-03T10:00:00.000Z', '2026-12-03T10:10:00.000Z'),
    reportRow('risk-a', '2026-12-03T10:01:00.000Z', 'GUARDIAN')];
  // DSP has NOT answered and IS a respondent — it still acts for itself …
  expect(planRiskReportAnswer({ policy, rows, ownAddress: 'DSP' }).act).toBe(true);
  // … but an address outside policy.report.respondents never acts, however the ledger looks
  const plan = planRiskReportAnswer({ policy, rows, ownAddress: 'UX-SUPER-AGENT' });
  expect(plan.act).toBe(false);
  expect(plan.why).toBe('UX-SUPER-AGENT is not a report respondent');
});
