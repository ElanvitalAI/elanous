// MISSION-CORRECTION-HEADLESS (0.4.12 · P1):
// Verifies parent->child correction callers outside classic dashboard (programmatic + CLI `eln mission correct`)
// and durable headless apply (ledger + worker event + stop/rerun + ask waiter wake-up).

import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyHeadlessMissionCorrection,
  headlessCorrectionLedgerPath,
  readPendingHeadlessCorrections,
  renderHeadlessCorrectionPrompt,
} from './headless-correction.js';
import {
  dispatchParentMissionCorrection,
  recordHeadlessMissionHandReply,
  type MissionHandReplyTarget,
} from './mission-hand-reply.js';
import {
  createMissionOutStore,
  registerMissionOutCommand,
  runMissionOutWorker,
  waitForMissionAnswer,
} from './mission-out.js';
import { readMissionWorkerEvents } from './mission-worker-events.js';
import { testMissionClaim } from './test-mission-claim.js';
import type { MissionLineEvent } from './mission-line.js';
import type { requestRemotePtyControl } from '../pty-shell/pty-control-ipc.js';

const roots: string[] = [];
const makeRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mission-headless-correction-'));
  roots.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const MISSION_ID = '11111111-2222-4333-8444-555555555555';

describe('MISSION-CORRECTION-HEADLESS — durable headless apply', () => {
  test('applyHeadlessMissionCorrection writes 0600 ledger, applies reply, emits worker event, and stops agent when stop=true', async () => {
    const stateRoot = makeRoot();
    const store = createMissionOutStore(stateRoot, { id: () => MISSION_ID });
    store.create({
      agent: 'codex',
      prompt: 'initial work',
      cwd: stateRoot,
      outputPath: join(stateRoot, 'out.tmp'),
      targetOutputPath: join(stateRoot, 'out.md'),
    });
    await store.setPids(MISSION_ID, { agentPid: 42424 }); // 출처: #33553 fake agent PID for stop verification

    const stoppedPids: number[] = [];
    const result = await applyHeadlessMissionCorrection(
      {
        stateRoot,
        missionId: MISSION_ID,
        text: 'Stop broad scan; edit only src/agent-mission/headless-correction.ts.',
        scope: 'src/agent-mission/headless-correction.ts',
        stop: true,
        priority: 'P0',
        replyTo: 1,
        actor: 'agent',
      },
      store,
      {
        terminateAgent: async (pid) => { stoppedPids.push(pid); },
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.recorded).toBe(true);
      expect(result.delivered).toBe(true);
      expect(result.delivery).toBe('headless-apply');
      expect(result.stopped).toBe(true);
      expect(result.state).toBe('correct 적용됨(headless:stop)');
    }
    expect(stoppedPids).toEqual([42424]);

    const replies = store.replies(MISSION_ID);
    expect(replies.length).toBe(1);
    expect(replies[0]).toMatchObject({
      kind: 'correct',
      source: 'parent-hand-reply',
      scope: 'src/agent-mission/headless-correction.ts',
      stop: true,
      priority: 'P0',
      replyTo: 1,
      state: 'correct 적용됨(headless:stop)',
    });

    const ledgerPath = headlessCorrectionLedgerPath(stateRoot, MISSION_ID);
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
    const pending = readPendingHeadlessCorrections(stateRoot, MISSION_ID);
    expect(pending.length).toBe(1);
    expect(pending[0]?.text).toBe('Stop broad scan; edit only src/agent-mission/headless-correction.ts.');

    const workerEvents = readMissionWorkerEvents(stateRoot, MISSION_ID);
    expect(
      workerEvents.some(
        (rec) => rec.event.kind === 'state' && rec.event.message?.includes('parent correction applied'),
      ),
    ).toBe(true);
  });

  test('applyHeadlessMissionCorrection skips agent stop when stop=false and fails closed on non-running or invalid fields', async () => {
    const stateRoot = makeRoot();
    const store = createMissionOutStore(stateRoot, { id: () => MISSION_ID });
    store.create({
      agent: 'claude',
      prompt: 'initial work',
      cwd: stateRoot,
      outputPath: join(stateRoot, 'out.tmp'),
      targetOutputPath: join(stateRoot, 'out.md'),
    });
    await store.setPids(MISSION_ID, { agentPid: 51515 }); // 출처: #33553 fake agent PID for non-stop verification

    let stopped = false;
    const okRes = await applyHeadlessMissionCorrection(
      {
        stateRoot,
        missionId: MISSION_ID,
        text: 'Keep tests focused on headless path.',
        scope: 'src/agent-mission',
        stop: false,
        priority: 'P1',
      },
      store,
      { terminateAgent: async () => { stopped = true; } },
    );
    expect(okRes).toMatchObject({ ok: true, delivered: true, delivery: 'headless-apply', stopped: false, state: 'correct 적용됨(headless)' });
    expect(stopped).toBe(false);

    const missingScope = await applyHeadlessMissionCorrection(
      { stateRoot, missionId: MISSION_ID, text: 'x', scope: '   ', stop: true, priority: 'P0' },
      store,
    );
    expect(missingScope).toMatchObject({ ok: false, recorded: false, delivered: false });

    await store.cancel(MISSION_ID);
    const afterCancel = await applyHeadlessMissionCorrection(
      { stateRoot, missionId: MISSION_ID, text: 'late', scope: 'src/a.ts', stop: true, priority: 'P0' },
      store,
    );
    expect(afterCancel).toMatchObject({ ok: false, recorded: false, delivered: false, reason: 'mission is cancelled' });
  });

  test('waitForMissionAnswer wakes immediately on matching headless correction', async () => {
    const stateRoot = makeRoot();
    const store = createMissionOutStore(stateRoot, { id: () => MISSION_ID });
    store.create({
      agent: 'codex',
      prompt: 'ask test',
      cwd: stateRoot,
      outputPath: join(stateRoot, 'out.tmp'),
      targetOutputPath: join(stateRoot, 'out.md'),
    });
    const ask = await store.reply(MISSION_ID, 'Should I refactor dashboard or CLI?', false, {
      kind: 'ask',
      defaults: 'CLI',
    });

    await recordHeadlessMissionHandReply(
      {
        missionId: MISSION_ID,
        kind: 'correct',
        text: 'Do not touch classic dashboard; wire CLI only.',
        replyTo: ask.sequence,
        scope: 'src/agent-mission/mission-out.ts',
        stop: false,
        priority: 'P0',
      },
      store,
      { stateRoot },
    );

    const answer = await waitForMissionAnswer(store, MISSION_ID, ask, 'CLI', { sleep: async () => {} });
    expect(answer).toMatchObject({
      text: 'Do not touch classic dashboard; wire CLI only.',
      usedDefault: false,
      kind: 'correct',
      scope: 'src/agent-mission/mission-out.ts',
      stop: false,
      priority: 'P0',
    });
  });

  test('runMissionOutWorker consumes pending stop=true headless correction and re-invokes agent with correction directive', async () => {
    const stateRoot = makeRoot();
    const outPath = join(stateRoot, 'out.tmp');
    const targetPath = join(stateRoot, 'out.md');
    const store = createMissionOutStore(stateRoot, { id: () => MISSION_ID });
    store.create({
      agent: 'codex',
      prompt: 'Implement feature X',
      cwd: stateRoot,
      outputPath: outPath,
      targetOutputPath: targetPath,
    });

    const seenPrompts: string[] = [];
    await runMissionOutWorker(stateRoot, MISSION_ID, async (_record, prompt) => {
      seenPrompts.push(prompt);
      if (seenPrompts.length === 1) {
        // Parent issues a headless stop=true correction mid-flight; first attempt exits non-zero.
        const applied = await dispatchParentMissionCorrection(
          {
            stateRoot,
            missionId: MISSION_ID,
            text: 'Narrow scope to headless-correction.ts only.',
            scope: 'src/agent-mission/headless-correction.ts',
            stop: true,
            priority: 'P0',
          },
          { store },
        );
        expect(applied.ok).toBe(true);
        return { code: 143, stderr: 'SIGTERM from parent correction' };
      }
      writeFileSync(outPath, 'Completed narrowed scope cleanly.\n', 'utf8');
      return { code: 0 };
    }, testMissionClaim);

    expect(seenPrompts.length).toBe(2);
    expect(seenPrompts[0]).not.toContain('[Elanous parent correction');
    expect(seenPrompts[1]).toContain('[Elanous parent correction');
    expect(seenPrompts[1]).toContain('scope=src/agent-mission/headless-correction.ts');
    expect(seenPrompts[1]).toContain('Narrow scope to headless-correction.ts only.');
    expect(readPendingHeadlessCorrections(stateRoot, MISSION_ID)).toEqual([]);
    expect(store.read(MISSION_ID)?.status).toBe('completed');
    expect(store.read(MISSION_ID)?.result).toContain('Completed narrowed scope cleanly.');
  });
});

describe('MISSION-CORRECTION-HEADLESS — parent->child caller outside classic dashboard', () => {
  test('dispatchParentMissionCorrection routes PTY-bound missions to pty-arbiter and headless missions to headless-apply', async () => {
    const stateRoot = makeRoot();
    const store = createMissionOutStore(stateRoot, { id: () => MISSION_ID });
    store.create({
      agent: 'codex',
      prompt: 'route test',
      cwd: stateRoot,
      outputPath: join(stateRoot, 'out.tmp'),
      targetOutputPath: join(stateRoot, 'out.md'),
    });

    // Headless (no PTY target) -> headless-apply
    const headlessResult = await dispatchParentMissionCorrection(
      {
        stateRoot,
        missionId: MISSION_ID,
        text: 'Apply headless correction without dashboard.',
        scope: 'src/agent-mission',
        stop: false,
        priority: 'P1',
      },
      { store },
    );
    expect(headlessResult).toMatchObject({ ok: true, recorded: true, delivered: true, delivery: 'headless-apply' });

    // PTY-bound -> pty-arbiter
    const ptyTarget: MissionHandReplyTarget = {
      missionId: MISSION_ID,
      attemptId: 'attempt-1',
      agent: 'codex',
      token: 'tok',
      nexusUrl: 'http://nexus.invalid',
      ptyId: 'pty-9',
      runId: 'run-9',
    };
    let ptyCalled = false;
    const ptyResult = await dispatchParentMissionCorrection(
      {
        stateRoot,
        missionId: MISSION_ID,
        text: 'Apply PTY correction.',
        scope: 'src/agent-mission',
        stop: true,
        priority: 'P0',
        actor: 'agent',
        replyTo: 1,
        runId: 'run-9',
        target: ptyTarget,
      },
      {
        postLine: async (input): Promise<MissionLineEvent> => ({
          ...input,
          sequence: 2,
          createdAt: new Date(0).toISOString(),
          done: false,
        }),
        control: async (..._args: Parameters<typeof requestRemotePtyControl>) => {
          ptyCalled = true;
          return { status: 'success' } as Awaited<ReturnType<typeof requestRemotePtyControl>>;
        },
      },
    );
    expect(ptyCalled).toBe(true);
    expect(ptyResult).toMatchObject({ ok: true, recorded: true, delivered: true, delivery: 'pty-arbiter' });
  });

  test('`eln mission correct` CLI applies headless correction outside classic dashboard and emits JSON', async () => {
    const stateRoot = makeRoot();
    const store = createMissionOutStore(stateRoot, { id: () => MISSION_ID });
    store.create({
      agent: 'claude',
      prompt: 'cli correction target',
      cwd: stateRoot,
      outputPath: join(stateRoot, 'out.tmp'),
      targetOutputPath: join(stateRoot, 'out.md'),
    });

    const stdout: string[] = [];
    const stderr: string[] = [];
    const cli = new Command();
    registerMissionOutCommand(cli, {
      stateRoot: () => stateRoot,
      write: (chunk) => { stdout.push(chunk); },
      error: (chunk) => { stderr.push(chunk); },
    });

    const prevExit = process.exitCode;
    process.exitCode = 0;
    try {
      await cli.parseAsync([
        'node', 'eln', 'mission', 'correct',
        '--mission', MISSION_ID,
        '--scope', 'src/agent-mission/mission-out.ts',
        '--no-stop',
        '--priority', 'P0',
        '--json',
        'Use CLI headless apply path.',
      ]);
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = prevExit ?? 0;
    }

    expect(stderr.join('')).toBe('');
    const parsed = JSON.parse(stdout.join('')) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      missionId: MISSION_ID,
      ok: true,
      recorded: true,
      delivered: true,
      delivery: 'headless-apply',
      stopped: false,
      state: 'correct 적용됨(headless)',
    });
    expect(readPendingHeadlessCorrections(stateRoot, MISSION_ID).length).toBe(1);
    expect(renderHeadlessCorrectionPrompt('base', readPendingHeadlessCorrections(stateRoot, MISSION_ID)))
      .toContain('Use CLI headless apply path.');
  });
});
