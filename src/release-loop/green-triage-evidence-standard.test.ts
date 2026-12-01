// JUDGE-STANDARD-ONE-YAML — green-triage reads graphs/policies/judge-standards.yaml evidence_standard: «파일별 원출력» never
// fails a row (FU note) · a JUD refusal marker stands only with a policy key (else «이의»). Literals only (rule 11).
import { expect, test } from 'bun:test';
import { loadJudgeStandards } from '../kit/judge-standards/index.js';
import { assessGreenTriageReadiness, type GreenTriageReceiptProbe } from './green-triage.js';

const std = loadJudgeStandards().evidence;
const HEAD = 'abcdefabcdefabcdefabcdefabcdefabcdefabcd';
const pass: GreenTriageReceiptProbe = { state: 'parsed', expectedHead: HEAD, receiptHead: HEAD, focusedCount: 3, focusedExit: 0 };

test('raw output missing on a same-head focused-exit-0 receipt → verified-pass with a FU note (was independent-fail)', () => {
  const probe = { ...pass, rawOutputMissing: true };
  expect(assessGreenTriageReadiness({ evidence: '#40897 merged', receiptPath: 'r', probe }).readiness).toBe('independent-fail');
  const r = assessGreenTriageReadiness({ evidence: '#40897 merged', receiptPath: 'r', probe, standard: std });
  expect(r.readiness).toBe('verified-pass');
  expect(r.detail).toContain('FU: raw-output-per-file');
});

test('a JUD «원출력 결손» refusal without a key → the receipt decides + «이의» · with a standard key → independent-fail', () => {
  const unkeyed = '#40897 merged · JUD NOT_SIGNED: 원출력 결손';
  const r = assessGreenTriageReadiness({ evidence: unkeyed, receiptPath: 'r', probe: pass, standard: std });
  expect(r.readiness).toBe('verified-pass');
  expect(r.detail).toContain('이의: 거절 근거키 없음 (no-key)');
  const keyed = `${unkeyed}\n근거키: focused-new-failure`;
  const k = assessGreenTriageReadiness({ evidence: keyed, receiptPath: 'r', probe: pass, standard: std });
  expect(k.readiness).toBe('independent-fail');
  expect(k.detail).toContain('근거키 focused-new-failure');
});

test('the standard never loosens a real gap: focused exit 1 with new failures stays independent-fail', () => {
  const probe: GreenTriageReceiptProbe = { ...pass, focusedExit: 1, focusedBaseline: { mine: 2, newFailures: ['src/x.test.ts'] } };
  expect(assessGreenTriageReadiness({ evidence: '#1 merged', receiptPath: 'r', probe, standard: std }).readiness).toBe('independent-fail');
});
