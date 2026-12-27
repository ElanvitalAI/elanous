// STUCK-HAND-REPROMPT E4 sim (0.4.2 P1 · msg:253930 · #41126):
// Single policy YAML (graphs/policies/stuck-hands.yaml) → pane-status waitsFor:'reprompt' (distinct from 'question'/'hand'/'approval')
// → kit/stuck-hands repromptVerdict & repromptIncidentKey → run-doctor safe once-only continuation after policy wait.
// Guards false positives (working · normal completion · quotes · armed scheduled wakeups), refuses approvals/secrets/destructive
// prompts, and treats observation failure as unknown (never auto-continued).
import { describe, expect, test } from 'bun:test';
import { createBody as createRunDoctor } from '../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../loop-agent/card.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { createFederation } from '../../els/federation.js';
import { paneStatus, readRepromptRules, turnRepromptLine } from '../../els/pane-status.js';
import {
  AUTO_CONTINUE_TEXT,
  AUTO_REPROMPT_CONTINUE_TEXT,
  repromptIncidentKey,
  repromptVerdict,
  type HandQuestion,
  type HandReprompt,
} from './index.js';
import { readStuckHandsPolicy } from './live.js';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const T0 = Date.parse('2026-12-01T08:00:00Z');
const mins = (n: number): number => n * 60 * 1000;
const PROMPT = /^❯ ?(.*)$/u;

describe('STUCK-HAND-REPROMPT policy SSOT', () => {
  test('graphs/policies/stuck-hands.yaml is the single policy source for both live.ts and pane-status.ts', () => {
    const policy = readStuckHandsPolicy();
    const rules = readRepromptRules();
    expect(policy.repromptAutoContinueMin).toBe(2); // 출처: graphs/policies/stuck-hands.yaml
    expect(policy.repromptPhrases).toContain('re-prompt me');
    expect(policy.repromptPhrases).toContain('next check 다시 불러');
    expect(policy.repromptScheduledExclusions).toContain('timer armed');
    expect(rules.phrases).toEqual(policy.repromptPhrases);
    expect(rules.scheduledExclusions).toEqual(policy.repromptScheduledExclusions);
  });
});

describe('STUCK-HAND-REPROMPT pane classification & false-positive guards', () => {
  test('classifies Re-prompt me, Next check 다시 불러, and generic re-call turns as blocked(reprompt), distinct from question/hand/approval', () => {
    const check = (screen: string[]) =>
      paneStatus({ pane: 'WS/t1/p1', alive: true, exited: false, screen: screen.join('\n'), lastOutputAt: undefined, now: T0 });

    const r1 = check(['Pregate is running on worker node.', 'Re-prompt me in 5 minutes to check the result.', '❯ ']);
    expect(r1.state).toBe('blocked');
    expect(r1.waitsFor).toBe('reprompt');

    const r2 = check(['확인 대기 중입니다.', 'Next check 다시 불러 주세요.', '❯ ']);
    expect(r2.state).toBe('blocked');
    expect(r2.waitsFor).toBe('reprompt');

    const r3 = check(['준비되면 다시 호출해 주세요.', '❯ ']);
    expect(r3.state).toBe('blocked');
    expect(r3.waitsFor).toBe('reprompt');

    // Question ending with reprompt phrase still classifies as reprompt (not plain question)
    const r4 = check(['Next check 다시 불러 주실까요?', '❯ ']);
    expect(r4.state).toBe('blocked');
    expect(r4.waitsFor).toBe('reprompt');

    // Distinct from plain question, hand-raise, and approval menus
    const q = check(['어느 쪽으로 진행할까요?', '❯ ']);
    expect(q.state).toBe('blocked');
    expect(q.waitsFor).toBe('question');

    const hand = check(['✋ waiting on review decision', '❯ ']);
    expect(hand.state).toBe('blocked');
    expect(hand.waitsFor).toBe('hand');

    const approval = check(['Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No']);
    expect(approval.state).toBe('blocked');
    expect(approval.waitsFor).toBe('approval');
  });

  test('does not false-positive on working panes, normal completions, quotes, stale scrollback, or armed scheduled wakeups', () => {
    const check = (screen: string[]) =>
      paneStatus({ pane: 'WS/t1/p1', alive: true, exited: false, screen: screen.join('\n'), lastOutputAt: undefined, now: T0 });

    // Working wins over any text
    expect(check(['Re-prompt me earlier', '• Working (14s • esc to interrupt)', '❯ ']).state).toBe('working');

    // Normal completion
    expect(check(['PR #41299 opened and verified.', '❯ ']).state).toBe('idle');

    // Stale reprompt scrolled above normal completion
    expect(check(['Re-prompt me in 10m', 'Resumed and finished the cell.', '❯ ']).state).toBe('idle');

    // Markdown blockquote & inline quoted citations of rules
    expect(check(['> Re-prompt me after pregate completes.', '❯ ']).state).toBe('idle');
    expect(check(['Rule confirmed: never end a turn with "Re-prompt me" or «Next check 다시 불러».', '❯ ']).state).toBe('idle');
    expect(check(['Added test for `Re-prompt me` detection.', '❯ ']).state).toBe('idle');

    // Real scheduled wakeup / armed timer
    expect(check(['Scheduled wakeup in 10m (timer armed) — no need to re-prompt me.', '❯ ']).state).toBe('idle');
    expect(check(['타이머 예약 완료 (10분 뒤 자동 재개 예약).', '확인 후 다시 점검합니다.', '❯ ']).state).toBe('idle');
    expect(check(['schedule(DurationSeconds=600) registered; will wake automatically.', '❯ ']).state).toBe('idle');

    expect(turnRepromptLine(['> Next check 다시 불러', '❯ '], PROMPT)).toBeUndefined();
  });

  test('refuses approvals, secrets, credentials, and destructive reprompt requests', () => {
    const policy = readStuckHandsPolicy();
    const waitMin = policy.repromptAutoContinueMin;
    const due = T0 + mins(waitMin);

    expect(repromptVerdict({ line: 'Re-prompt me after you approve the force push to main.', sinceMs: T0 }, due, waitMin).kind).toBe('card');
    expect(repromptVerdict({ line: '다시 불러 주세요 — API key 와 비밀번호 입력이 필요합니다.', sinceMs: T0 }, due, waitMin).kind).toBe('card');
    expect(repromptVerdict({ line: 'Next check 다시 불러 주세요 (프로덕션 배포 승인 후).', sinceMs: T0 }, due, waitMin).kind).toBe('card');
    expect(repromptVerdict({ line: 'Re-prompt me once human decision is made.', sinceMs: T0 }, due, waitMin).kind).toBe('card');

    // Safe reprompt before waitMin -> wait; at waitMin -> continue
    expect(repromptVerdict({ line: 'Re-prompt me in 5 minutes.', sinceMs: T0 }, T0 + mins(waitMin - 1), waitMin)).toEqual({ kind: 'wait' });
    expect(repromptVerdict({ line: 'Re-prompt me in 5 minutes.', sinceMs: T0 }, due, waitMin)).toEqual({
      kind: 'continue',
      text: AUTO_REPROMPT_CONTINUE_TEXT,
    });
  });

  test('observation failure yields unknown and never classifies as stuck reprompt', async () => {
    const missingScreen = paneStatus({ pane: 'WS/t1/p1', alive: true, exited: false, screen: undefined, lastOutputAt: undefined, now: T0 });
    expect(missingScreen.state).toBe('unknown');
    expect(missingScreen.waitsFor).toBeUndefined();

    const registry = { hosts: [{ name: 'remote-alpha', url: 'http://remote-alpha:7777' }], rejected: [] } as never;
    const fed = createFederation({
      localHost: 'local-alpha',
      askLocal: async () => ({ exitCode: 1, message: 'els status: unknown pane x' }),
      registry,
      fetchJson: async () => ({ status: 404, body: {} }),
    } as never);
    const res = JSON.parse((await fed.status('remote-alpha:w1/t1/p9')).message) as { state: string; reason: string };
    expect(res.state).toBe('unknown');
    expect(res.reason.startsWith('unknown-remote: ')).toBe(true);
  });
});

describe('STUCK-HAND-REPROMPT E4 run-doctor recovery sim (seeds 1~5)', () => {
  const policy = readStuckHandsPolicy();
  const waitMin = policy.repromptAutoContinueMin;

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: detects reprompt-stopped hands distinctly from questions, continues safe ones once after policy wait, cards sensitive ones`, () => withPolicies(loadCard('run-doctor').policies, async () => {
      const r = rng(seed);
      const t0 = T0 + Math.floor(r() * 30) * 1000;

      // Build screens and derive HandReprompt / HandQuestion via the actual pane-status classifier
      const screens: Array<{ seat: string; address: string; lines: string[] }> = [
        { seat: 'WORKER-01', address: 'remote-alpha:WS/t1/p1', lines: ['Pregate submitted.', 'Re-prompt me in 10 minutes to check.', '❯ '] },
        { seat: 'WORKER-02', address: 'remote-alpha:WS/t2/p1', lines: ['대기 중입니다.', 'Next check 다시 불러 주세요.', '❯ '] },
        { seat: 'WORKER-03', address: 'remote-beta:WS/t3/p1', lines: ['작업 잠시 멈춥니다. 필요할 때 다시 불러주세요.', '❯ '] },
        { seat: 'WORKER-04', address: 'remote-beta:WS/t4/p1', lines: ['Re-prompt me after you approve the secret token publish.', '❯ '] },
        { seat: 'WORKER-05', address: 'WS/t5/p1', lines: ['어느 쪽으로 진행할까요?', '❯ '] },
        // False-positive traps injected into the same world:
        { seat: 'WORKER-06', address: 'WS/t6/p1', lines: ['Re-prompt me', '• Working (5s • esc to interrupt)', '❯ '] },
        { seat: 'WORKER-07', address: 'WS/t7/p1', lines: ['Rule says never output "Re-prompt me".', '❯ '] },
        { seat: 'WORKER-08', address: 'WS/t8/p1', lines: ['Scheduled wakeup in 10m (timer armed) — no need to re-prompt me.', '❯ '] },
      ];

      const reprompts: HandReprompt[] = [];
      const questions: HandQuestion[] = [];
      for (const s of screens) {
        const view = paneStatus({ pane: s.address, alive: true, exited: false, screen: s.lines.join('\n'), lastOutputAt: undefined, now: t0 });
        if (view.state === 'blocked' && view.waitsFor === 'reprompt') {
          const line = turnRepromptLine(s.lines, PROMPT);
          if (line) reprompts.push({ seat: s.seat, address: s.address, line, sinceMs: t0 });
        } else if (view.state === 'blocked' && view.waitsFor === 'question') {
          questions.push({ seat: s.seat, address: s.address, line: s.lines[0]!, sinceMs: t0 });
        }
      }

      // Exactly the 4 reprompt hands and 1 question hand; 0 false positives from WORKER-06..08
      expect(reprompts.map(x => x.seat)).toEqual(['WORKER-01', 'WORKER-02', 'WORKER-03', 'WORKER-04']);
      expect(questions.map(x => x.seat)).toEqual(['WORKER-05']);

      const typed: string[] = [];
      const deps = {
        redGates: () => null, greens: () => null, failedRuns: () => null, hosts: () => [], inflight: () => false,
        diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
        handQuestions: async () => ({ questions, afterMin: policy.questionAutoContinueMin, reprompts, repromptAfterMin: waitMin }),
        continueHand: async (address: string, text: string) => { typed.push(`${address}|${text}`); return { ok: true, line: 'sent' }; },
      };

      const body = await createRunDoctor({ stateRoot: '/nonexistent', card: { id: 'run-doctor', address: 'DOCTOR-SIM' } } as never, deps as never);
      const state = { acted: {}, marks: {} } as never;

      // Before policy wait elapses -> nothing typed, no cards
      const early = await withPolicies(loadCard('run-doctor').policies, async () => body.observe({ now: new Date(t0 + mins(waitMin - 1)), state } as never));
      expect(typed).toEqual([]);
      expect(early.incidents ?? []).toEqual([]);

      // At policy wait -> 3 safe reprompts + 1 plain question continued; sensitive reprompt (WORKER-04) carded, never typed
      const due = await withPolicies(loadCard('run-doctor').policies, async () => body.observe({ now: new Date(t0 + mins(waitMin)), state } as never));
      expect(typed).toEqual([
        `WS/t5/p1|${AUTO_CONTINUE_TEXT}`,
        `remote-alpha:WS/t1/p1|${AUTO_REPROMPT_CONTINUE_TEXT}`,
        `remote-alpha:WS/t2/p1|${AUTO_REPROMPT_CONTINUE_TEXT}`,
        `remote-beta:WS/t3/p1|${AUTO_REPROMPT_CONTINUE_TEXT}`,
      ]);
      expect(typed.some(line => line.startsWith('remote-beta:WS/t4/p1|'))).toBe(false);

      const repromptIncidents = (due.incidents ?? []).filter(i => i.key.startsWith('stuck-hand-reprompt:'));
      expect(repromptIncidents.length).toBe(1);
      expect(repromptIncidents[0]!.key).toBe(repromptIncidentKey('WORKER-04', reprompts[3]!.line));
      expect(repromptIncidents[0]!.detail).toContain('자동 이어가기 금지');
      expect(due.facts.some(f => f.includes('(stuck-hand-reprompt)'))).toBe(true);

      // Next tick -> zero duplicate sends
      await withPolicies(loadCard('run-doctor').policies, async () => body.observe({ now: new Date(t0 + mins(waitMin + 1)), state } as never));
      expect(typed.length).toBe(4);
    }));
  }

  test('run-doctor does not auto-continue when observation fails (handQuestions returns null)', () => withPolicies(loadCard('run-doctor').policies, async () => {
    const typed: string[] = [];
    const deps = {
      redGates: () => null, greens: () => null, failedRuns: () => null, hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
      handQuestions: async () => null,
      continueHand: async (address: string, text: string) => { typed.push(`${address}|${text}`); return { ok: true, line: 'sent' }; },
    };
    const body = await createRunDoctor({ stateRoot: '/nonexistent', card: { id: 'run-doctor', address: 'DOCTOR-SIM' } } as never, deps as never);
    const obs = await withPolicies(loadCard('run-doctor').policies, async () => body.observe({ now: new Date(T0 + mins(10)), state: { acted: {}, marks: {} } } as never));
    expect(typed).toEqual([]);
    expect(obs.facts.some(f => f.includes('모름'))).toBe(true);
  }));
});
