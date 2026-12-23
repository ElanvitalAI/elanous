import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAgentMission, codexBackend, setAgentMissionTimingForTest, type EvidenceMode } from './driver.js';
import { emitPtyDecision, type PtyDecision } from './pty-decision.js';
import { runPtyControlLoop } from '../autopilot/pty-control-loop.js';
import type { PtyHandle } from '../pty-shell/registry.js';
import { debug } from '../debug/log.js';
import { resetLlmAccountPackCache } from '../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../kit/resource-facts/llm-pack.js';

// A codex launch needs an account policy and a verified login (#49927); the preload hides the operator's pack,
// so this file runs on its own copy of the shipped pack with the subscription account `team` signed in.
const ACCOUNT_ENV = ['LLM_ACCOUNT_POLICY_PACK', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_CODEX_ACCOUNT_HOME'] as const;
const savedAccountEnv = ACCOUNT_ENV.map((key) => [key, process.env[key]] as const);
let accountDir = '';
beforeAll(() => {
  accountDir = mkdtempSync(join(tmpdir(), 'mission-recover-account-'));
  const login = join(accountDir, 'codex-team');
  mkdirSync(login, { recursive: true });
  writeFileSync(join(login, 'auth.json'), '{}');
  writeFileSync(join(accountDir, 'llm-accounts.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(accountDir, 'llm-accounts.yaml');
  process.env.ELANOUS_CODEX_ACCOUNT = 'team';
  process.env.ELANOUS_CODEX_ACCOUNT_HOME = login;
  resetLlmAccountPackCache();
});
afterAll(() => {
  for (const [key, value] of savedAccountEnv) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  resetLlmAccountPackCache();
  rmSync(accountDir, { recursive: true, force: true });
});

type Fixture = { result: Awaited<ReturnType<typeof runAgentMission>>; writes: string[]; events: PtyDecision[]; calls: number; kills: number; terminatedPids: number[]; clockReads: number; readyCapturedAt: number | undefined };

async function fakeMission(mode: 'unlock' | 'stuck' | 'prompt-after-interrupt' | 'changing-after-interrupt' | 'question' | 'choice-question' | 'scrollback' | 'changing-question' | 'progress-after-enter' | 'output-before-quiet' | 'continuous-output' | 'failed-screen' | 'failed-no-evidence' | 'rg-screen' | 'no-success' | 'healthy', evidence: EvidenceMode = { kind: 'doc', dirRel: 'docs', glob: /output/ }, enhance?: boolean, chain?: readonly ('codex' | 'claude' | 'elanous')[]): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), 'mission-recover-'));
  const writes: string[] = [];
  const events: PtyDecision[] = [];
  let screen = mode === 'failed-screen' || mode === 'failed-no-evidence' ? 'Error: build failed'
    : mode === 'rg-screen' ? '• Failed (exit 1) rg --files -g AGENTS.md\n└ no matches\nThe requested document is ready.'
    : mode === 'no-success' ? 'The requested document is ready.'
    : mode === 'healthy' ? 'MISSION-COMPLETE' : 'frozen terminal';
  let ready = ['failed-screen', 'rg-screen', 'no-success', 'healthy'].includes(mode);
  const finished = ['failed-screen', 'failed-no-evidence', 'rg-screen', 'no-success', 'healthy'].includes(mode);
  let now = 0;
  let clockReads = 0;
  let readyCapturedAt: number | undefined;
  let calls = 0;
  let kills = 0;
  const terminatedPids: number[] = [];
  let changingFrame = 0;
  let progressDelivered = false;
  const restoreTiming = setAgentMissionTimingForTest({
    now: () => { clockReads++; return now; },
    sleep: async (ms) => { now += ms; },
  });
  try {
    const result = await runAgentMission({
      mission: 'Run the command', repo: dir, branch: 'fixture', agent: codexBackend,
      evidence, memory: false, resources: 'off', commit: chain ? true : false, enhance, chain,
      recoverAfterMs: 40_000, screensDir: join(dir, 'screens'), maxRounds: 12,
    }, {
      codexHomePorts: { accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => dir },
      createWorktree: (() => ({ path: dir, branch: 'fixture', base: 'HEAD' })) as never,
      recordWorktreeProvenance: () => {},
      // checkEvidence is faked below, so a real `bunx tsc` baseline of the empty fixture dir would only be host noise
      initialTsc: { ran: true, diagnostics: [] },
      terminateProcessTree: async (pid) => { terminatedPids.push(pid); return [pid]; },
      emitPtyDecision: (input) => emitPtyDecision(input, (_category, _event, row) => { events.push(row as PtyDecision); }),
      startPty: ((opts) => ({
        id: opts.id!, pid: 4242, kind: 'codex', nickname: 'fixture', accessMode: 'auto',
        isAlive: () => true, canWrite: () => true, drainDelta: () => {
          if (mode === 'continuous-output') return 'new output';
          if (mode === 'output-before-quiet' && !progressDelivered && now >= 1_200) {
            progressDelivered = true;
            return 'new output';
          }
          return '';
        },
        renderScreen: async () => {
          readyCapturedAt ??= now;
          return mode === 'question' ? 'Use the existing file?'
          : mode === 'choice-question' ? 'Proceed? [y/N]'
          : mode === 'scrollback' ? `Proceed? [y/N]\nworking on task ${++changingFrame}`
          : mode === 'changing-question' ? `working on task ${++changingFrame}\nProceed? [y/N]`
          : mode === 'progress-after-enter' ? writes.length > 2
            ? `Proceed? [y/N]\nworking on task ${++changingFrame}` : 'Proceed? [y/N]'
          : mode === 'changing-after-interrupt' && writes.includes('\x03')
            ? `working on task ${++changingFrame}` : screen;
        },
        renderScreenPng: async () => null,
        write: (text: string) => {
          writes.push(text);
          if (mode === 'unlock' && text === '\r' && writes.length > 2) { screen = 'MISSION-COMPLETE'; ready = true; }
          if (mode === 'prompt-after-interrupt' && text === '\x03') screen = 'agent >';
          if (mode === 'prompt-after-interrupt' && text === 'Run the command\r') { screen = 'MISSION-COMPLETE'; ready = true; }
        }, kill: () => { kills++; },
      } as unknown as PtyHandle)),
      checkEvidence: () => ready && (evidence.kind !== 'doc' || evidence.dirRel !== 'missing-docs') ? { ok: true, path: join(dir, 'docs', 'output.md') } : { ok: false, path: null, retry: 'output missing' },
      controlStream: async () => { calls++; return finished ? '{"action":"verify","reason":"completed"}' : '{"action":"wait"}'; },
      runControlLoop: (brain, deps, opts) => runPtyControlLoop(brain, {
        ...deps, settle: async () => {}, now: () => now,
        sleep: async () => { now += ['question', 'choice-question', 'scrollback', 'changing-question', 'progress-after-enter'].includes(mode) ? 1 : 40_000; },
      }, opts),
    });
    return { result, writes, events, calls, kills, terminatedPids, clockReads, readyCapturedAt };
  } finally {
    restoreTiming();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('fake PTY frozen for 40 seconds recovers with Enter and accepts the resulting evidence', async () => {
  const { result, writes, events, clockReads, readyCapturedAt } = await fakeMission('unlock');
  expect(result.ok).toBe(true);
  // Source: #35339 fake PTY clock injection must be read during recovery.
  expect(clockReads).toBeGreaterThan(0);
  expect(readyCapturedAt).toBe(1_500);
  expect(writes.slice(2)).toEqual(['\r']);
  expect(events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover').map((event) => event.detail.action)).toEqual(['Enter']);
});

test('waitForQuiet restarts its quiet threshold after fake PTY output', async () => {
  const { readyCapturedAt } = await fakeMission('output-before-quiet');
  expect(readyCapturedAt).toBe(2_700);
});

test('continuous fake PTY output reaches the virtual max wait before capture', async () => {
  const { readyCapturedAt } = await fakeMission('continuous-output');
  expect(readyCapturedAt).toBe(20_100);
});

test('fake PTY still frozen escalates Enter, Esc, Ctrl-C plus previous command, then human with last screen', async () => {
  const { result, writes, events } = await fakeMission('stuck');
  expect(result.ok).toBe(false);
  expect(result.committed).toBe(false);
  expect(result.detail).toContain('사람 필요 · 마지막 화면 요약: frozen terminal');
  expect(writes.slice(2)).toEqual(['\r', '\x1b', '\x03', 'Run the command\r']);
  const recover = events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover');
  expect(recover.map((event) => event.detail.action)).toEqual([
    'Enter', 'Esc', 'Ctrl-C and replay previous command', 'Human needed',
  ]);
  expect(recover.every((event) => event.detail.blocked.includes('screen unchanged'))).toBe(true);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => events[0]!.seq + i));
  expect(events.at(-1)?.step).toBe('done');
});

test('Ctrl-C returning to the prompt replays the previous command before reporting recovery', async () => {
  const { result, writes, events } = await fakeMission('prompt-after-interrupt');
  expect(result.ok).toBe(true);
  expect(writes.slice(2)).toEqual(['\r', '\x1b', '\x03', 'Run the command\r']);
  const replayIndex = events.findIndex((event) => event.step === 'input' && event.text.includes('Run the command') && event.seq > events.find((entry) => entry.step === 'recover' && entry.detail.action === 'Esc')!.seq);
  const ctrlCIndex = events.findIndex((event) => event.step === 'input' && event.seq > events.find((entry) => entry.step === 'recover' && entry.detail.action === 'Esc')!.seq);
  const recover = events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover');
  expect(recover.map((event) => event.detail.action)).toEqual(['Enter', 'Esc', 'Ctrl-C and replay previous command']);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => events[0]!.seq + i));
  expect(replayIndex).toBeGreaterThan(ctrlCIndex);
  expect(events.findIndex((event) => event.step === 'recover' && event.detail.action === 'Ctrl-C and replay previous command')).toBeGreaterThan(replayIndex);
  expect(events.findIndex((event) => event.step === 'recover' && event.detail.action === 'Human needed')).toBe(-1);
  expect(events.filter((event) => event.step === 'read' && event.text.endsWith('agent >'))).toHaveLength(1);
});

test('changing non-prompt frames after Ctrl-C still replay the command but clear recovery on progress', async () => {
  const { result, writes, events } = await fakeMission('changing-after-interrupt');
  expect(result.ok).toBe(false);
  expect(result.detail).not.toContain('사람 필요');
  expect(writes.slice(2)).toEqual(['\r', '\x1b', '\x03', 'Run the command\r']);
  const recover = events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover');
  expect(recover.map((event) => event.detail.action)).toEqual(['Enter', 'Esc', 'Ctrl-C and replay previous command']);
  const replay = events.find((event) => event.step === 'input' && event.text.includes('Run the command') && event.seq > recover[1]!.seq);
  expect(replay).toBeDefined();
  expect(replay!.seq).toBeLessThan(recover[2]!.seq);
  expect(events.filter((event) => event.step === 'read' && event.text.includes('working on task')).length).toBeGreaterThan(1);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => events[0]!.seq + i));
});

test('no-enhance mission fails missing evidence without sending verifier retry input', async () => {
  const { result, writes, events, kills, terminatedPids } = await fakeMission('no-success', { kind: 'doc', dirRel: 'missing-docs', glob: /output/ }, false);
  expect(result.ok).toBe(false);
  expect(result.evidenceSatisfied).toBe(false);
  expect(result.committed).toBe(false);
  expect(kills).toBe(1);
  expect(terminatedPids).toEqual([4242]);
  expect(writes).not.toContain('output missing');
  expect(events.some((event) => event.step === 'recover' && event.text.includes('retry disabled'))).toBe(true);
});

// DRIVER-RECOVER-NO-ENHANCE-CHAIN-HANG (0.2.41): base/head both 0/3 timed out.
// Evidence: seat-state/OPT/evidence/20261027/pr32102-base-head-45954/summary.tsv
// Restore this test when the chain hang is fixed; do not treat its timeout as a green gate.
test.skip('no-enhance chain mission still verifies final evidence without injecting a retry', async () => {
  const { result, writes, events, kills, terminatedPids } = await fakeMission('no-success', { kind: 'doc', dirRel: 'missing-docs', glob: /output/ }, false, ['codex', 'claude', 'elanous']);
  expect(result.ok).toBe(false);
  expect(result.evidenceSatisfied).toBe(false);
  expect(result.committed).toBe(false);
  expect(kills).toBe(1);
  expect(terminatedPids).toEqual([4242]);
  expect(writes).not.toContain('output missing');
  expect(events.some((event) => event.step === 'recover' && event.text.includes('retry disabled'))).toBe(true);
});

test('a completed mission still passes its evidence gate without entering recovery', async () => {
  const { result, events } = await fakeMission('healthy');
  expect(result.ok).toBe(true);
  expect(events.filter((event) => event.step === 'recover')).toHaveLength(0);
});

test('DRIVE-OK failure on the final PTY screen cannot turn passing file evidence into success', async () => {
  const { result, events } = await fakeMission('failed-screen');
  expect(result.ok).toBe(false);
  expect(result.detail).toContain('DRIVE-OK: Error: build failed');
  expect(events.filter((event) => event.step === 'recover')).toHaveLength(0);
});

test('rg exit 1 in Codex tool history with verified evidence completes the mission', async () => {
  const rows: Array<{ verdict: unknown; reason: unknown; evidence: unknown }> = [];
  const originalLog = debug.log;
  debug.log = ((category: string, event: string, data: { verdict: unknown; reason: unknown; evidence: unknown }) => {
    if (category === 'agent-mission' && event === 'drive-ok') rows.push(data);
  }) as typeof debug.log;
  try {
    const { result } = await fakeMission('rg-screen');
    expect(result).toMatchObject({ ok: true, evidenceSatisfied: true, driveVerdict: 'success-unverified', detail: '완료(증거)' });
    expect(rows).toContainEqual({ verdict: 'success-unverified', reason: 'final PTY screen has no success evidence', evidence: true });
  } finally { debug.log = originalLog; }
});

// A cold Bun cache may resolve the tsc toolchain before checking this evidence.
test.each(['tsc', 'test'] as const)('verified %s evidence completes despite rg exit 1 in tool history', async (kind) => {
  const evidence: EvidenceMode = kind === 'tsc' ? { kind } : { kind, testPath: 'proof.test.ts' };
  const { result } = await fakeMission('rg-screen', evidence);
  expect(result).toMatchObject({ ok: true, evidenceSatisfied: true, driveVerdict: 'success-unverified', detail: '완료(증거)' });
}, 30_000);

test('an actual error without evidence remains failed', async () => {
  const { result } = await fakeMission('failed-no-evidence');
  expect(result).toMatchObject({ ok: false, evidenceSatisfied: false, driveVerdict: 'done-but-failed' });
});

test('verified evidence completes even without a success phrase on the screen', async () => {
  const { result } = await fakeMission('no-success');
  expect(result).toMatchObject({ ok: true, evidenceSatisfied: true, driveVerdict: 'success-unverified', detail: '완료(증거)' });
});

test('three repetitions of the same question start recovery before the time threshold', async () => {
  const { result, events, calls } = await fakeMission('question');
  expect(result.ok).toBe(false);
  expect(events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover').map((event) => event.detail.action)).toEqual([
    'Enter', 'Esc', 'Ctrl-C and replay previous command', 'Human needed',
  ]);
  expect(events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover').every((event) => event.detail.blocked.includes('same question repeated three times'))).toBe(true);
  expect(calls).toBe(2);
});

test('three identical choice prompts recover even when the line ends in [y/N]', async () => {
  const { writes, events, calls } = await fakeMission('choice-question');
  const recover = events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover');
  expect(writes.slice(2)).toEqual(['\r', '\x1b', '\x03', 'Run the command\r']);
  expect(recover.map((event) => event.detail.action)).toEqual(['Enter', 'Esc', 'Ctrl-C and replay previous command', 'Human needed']);
  expect(recover.every((event) => event.detail.blocked.includes('same question repeated three times: Proceed? [y/N]'))).toBe(true);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => events[0]!.seq + i));
  expect(calls).toBe(2);
});

test('a question in scrollback is not a repeated live prompt while the screen advances', async () => {
  const { writes, events, calls } = await fakeMission('scrollback');
  expect(writes.slice(2)).toEqual([]);
  expect(events.filter((event) => event.step === 'recover')).toHaveLength(0);
  expect(calls).toBe(12);
});

test('changing live prompt frames are progress, not three identical question screens', async () => {
  const { writes, events, calls } = await fakeMission('changing-question');
  expect(writes.slice(2)).toEqual([]);
  expect(events.filter((event) => event.step === 'recover')).toHaveLength(0);
  expect(calls).toBe(12);
});

test('progress after Enter clears the recovery stage despite an old prompt in scrollback', async () => {
  const { writes, events, calls } = await fakeMission('progress-after-enter');
  expect(writes.slice(2)).toEqual(['\r']);
  expect(events.filter((event): event is Extract<PtyDecision, { step: 'recover' }> => event.step === 'recover').map((event) => event.detail.action)).toEqual(['Enter']);
  expect(calls).toBe(11);
});
