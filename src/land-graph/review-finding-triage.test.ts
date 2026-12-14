import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { classifyFinding, loadReviewTriagePolicy, parseReviewTriagePolicy, parseShortstat, REVIEW_TRIAGE_POLICY_FILE, triageFindings, triageRationale } from './review-finding-triage.js';
import { classifyFindings, loadReviewWaiverPolicy } from './review-waiver.js';
import { SAMPLES_1212, SECURITY_ONLY } from '../ux-sim/sim-world/supervisors/review-fail-auto-classify.js';

const policy = loadReviewTriagePolicy();

describe('REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE — terra FAIL findings are triaged by policy', () => {
  test('ten real 12-12 terra FAILs: delegate 5 · repair 4 · split 1', () => {
    const got = SAMPLES_1212.map(s => [s.pr, triageFindings({ findings: s.findings }, policy).verdict]);
    expect(got).toEqual(SAMPLES_1212.map(s => [s.pr, s.expect]));
    const n = (v: string) => got.filter(([, x]) => x === v).length;
    expect([n('delegate'), n('repair'), n('split')]).toEqual([5, 4, 1]);
  });

  test('a security-4 text finding is post-landing: it never blocks by itself', () => {
    const t = triageFindings({ findings: SECURITY_ONLY.findings }, policy);
    expect(t.verdict).toBe('delegate');
    expect(t.findings[0]!.cls).toBe('security-post');
    // terra r1 #3: a secret finding whose effect also breaks the function (VM creation fails) keeps that effect as core.
    const mixed = triageFindings({ findings: SAMPLES_1212.find(s => s.pr === 45149)!.findings }, policy);
    expect(mixed.findings[0]!.cls).toBe('core');
  });

  test('a policy that makes security block is refused at load (12-07 21:5x)', () => {
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8').replace('blocking: [core]', 'blocking: [core, security-post]');
    expect(() => parseReviewTriagePolicy(text)).toThrow(/security/);
  });

  test('three shapes: core defect = must · edge / scope / proof = rejected · big core = split', () => {
    expect(classifyFinding('같은 명령을 두 경로로 호출하면 동시에 실행된다.', policy).cls).toBe('core');
    expect(classifyFinding('`f()`는 테스트에서만 호출되어 실제 경로에 연결되지 않는다.', policy).cls).toBe('scope-split');
    expect(classifyFinding('요청된 per-slug 장면을 추가하라.', policy).cls).toBe('proof-request');
    expect(classifyFinding('실패 원인이 로그에서 사라진다.', policy).cls).toBe('edge');
    expect(classifyFinding('E1 장면의 시드 결과가 제시되지 않았다.', policy).rule).toBe('contract-edge');
    const core = ['동시에 실행된다', '파일을 덮어쓴다', '요청이 영구 기아된다', '예외를 처리하지 않아 busy 상태로 남는다'];
    expect(triageFindings({ findings: core }, policy).verdict).toBe('split');
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(triageFindings({ findings: core.slice(0, 1), size: { files: 40, lines: 3000 } }, policy).verdict).toBe('split');
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(triageFindings({ findings: core.slice(0, 1), size: { files: 3, lines: 120 } }, policy).verdict).toBe('repair');
    // a repeated FAIL round splits the goal (no third round on the whole goal)
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(triageFindings({ findings: core.slice(0, 1), size: { files: 3, lines: 120 }, failRounds: 2 }, policy).verdict).toBe('split');
    expect(triageFindings({ findings: ['요청된 장면을 추가하라.'], failRounds: 3 }, policy).verdict).toBe('delegate');
  });

  test('the delegate rationale tags every finding with a waiver class (classifyFindings reads it)', () => {
    const s = SAMPLES_1212.find(x => x.pr === 45736)!;
    const t = triageFindings({ findings: s.findings }, policy);
    const r = triageRationale(t, 'crown-1205-1143-over-strict', '2026-12-12T22:00:00Z');
    expect(r.text.startsWith('[review-over-strict]')).toBe(true);
    expect(classifyFindings(s.findings, { ...r }, loadReviewWaiverPolicy())).toEqual(t.findings.map(f => f.cls));
  });

  test('git shortstat parses into files ⊕ changed lines', () => {
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(parseShortstat('3 files changed, 72 insertions(+), 3 deletions(-)')).toEqual({ files: 3, lines: 75 });
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(parseShortstat('1 file changed, 2 deletions(-)')).toEqual({ files: 1, lines: 2 });
    expect(parseShortstat(null)).toBeNull();
  });
});

describe('REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE — the cell contract decides core vs edge (12-13 «코어 C 줄 · 엣지 E 줄»)', () => {
  const contract = { core: ['같은 키의 cron 작업은 한 번만 실행된다(중복 억제)'], edges: ['SIGTERM 을 무시하는 손자 프로세스가 남는 경우의 잠금 해제 창', '실제 cron-run 장기 실행 중 다른 키 진행'] };
  test('a finding closer to an E line than to every C claim is edge · a C-line defect stays core', () => {
    expect(classifyFinding('`finish()`는 SIGTERM 을 무시하는 손자 프로세스가 남는 경우 잠금 해제 창에서 중복 실행이 된다.', policy, contract).rule).toBe('contract-edge-line');
    expect(classifyFinding('같은 키의 cron 작업이 두 경로로 동시에 실행된다(중복 억제 실패).', policy, contract).cls).toBe('core');
    expect(classifyFinding('`finish()`는 SIGTERM 을 무시하는 손자 프로세스가 남는 경우 잠금 해제 창에서 중복 실행이 된다.', policy, null).cls).toBe('core');
  });
  test('round 1: an edge-only FAIL is delegated on its first round (no round-2 wait)', () => {
    expect(triageFindings({ findings: ['요청된 per-slug 장면을 추가하라.', '실패 원인이 로그에서 사라진다.'], failRounds: 1 }, policy).verdict).toBe('delegate');
  });
});
