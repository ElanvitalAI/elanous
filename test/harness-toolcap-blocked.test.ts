// CHILD-HARNESS-TOOLCAP-BLOCKED reproduction test:
// Distinguishes tool-limit exhaustion (interim -> CONTINUE resumes same session)
// from genuine failures (END blocked -> stops immediately) and normal completion (END done).
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  childHarnessEndState,
  childHarnessReplyIsInterim,
  continueChildHarness,
} from '../src/worker/child-harness-continue.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../src/worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../src/worker/fleet.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function gitHead(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8' }).trim();
}

function makeFakeDriver(replies: readonly string[], sessionId: string) {
  const repo = mkdtempSync(join(tmpdir(), 'toolcap-blocked-'));
  tempDirs.push(repo);
  let starts = 0;
  const argvs: string[][] = [];
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv) {
      argvs.push([...argv]);
      const reply = replies[starts++] ?? 'CHILD_HARNESS_END blocked unexpected extra turn';
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId, reply })}\n`));
        child.emit('close', 0);
      }, 1);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => true,
  };
  const driver = createChildHarnessFleetDriver(host, {
    continueSettings: { maxContinues: 2, perTurnWallMs: 900_000 },
    afterDone: null,
    salvagePushPolicy: null,
    rulesGatePolicy: null,
    shipToHqPolicy: null,
  });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  return { driver, policy, repo, argvs, getStarts: () => starts };
}

describe('CHILD-HARNESS-TOOLCAP-BLOCKED', () => {
  test('tool-limit exhaustion is classified as interim and CONTINUE resumes the same session to done', async () => {
    const ko = makeFakeDriver(
      [
        '도구 사용 예산 소진으로 도구 호출 중단\nCHILD_HARNESS_END blocked 도구 한도에 닿아 중단',
        'CHILD_HARNESS_END done PR #42901 opened',
      ],
      'sess-ko-cap',
    );
    const koSpawned = await ko.driver.spawn({ goal: 'ko toolcap cell', owner: 'test', params: { repo: ko.repo, runtime: 'eln' } }, ko.policy, () => {});
    await ko.driver.cleanup!(koSpawned.ref, ko.policy);
    const koEnd = ko.driver.end(koSpawned.ref);

    expect(koEnd?.state).toBe('done');
    expect(koEnd?.turns).toBe(2);
    expect(koEnd?.sessionId).toBe('sess-ko-cap');
    expect(ko.getStarts()).toBe(2);
    expect(ko.argvs[1]?.includes('--session')).toBe(true);
    expect(ko.argvs[1]?.includes('sess-ko-cap')).toBe(true);
    expect(ko.argvs[1]?.at(-1)).toContain('Continue the SAME session.');

    const en = makeFakeDriver(
      [
        'CHILD_HARNESS_END blocked this seat turn reached its tool limit (100 tools)',
        'CHILD_HARNESS_END done PR #42902 opened',
      ],
      'sess-en-cap',
    );
    const enSpawned = await en.driver.spawn({ goal: 'en toolcap cell', owner: 'test', params: { repo: en.repo, runtime: 'eln' } }, en.policy, () => {});
    await en.driver.cleanup!(enSpawned.ref, en.policy);
    const enEnd = en.driver.end(enSpawned.ref);

    expect(enEnd?.state).toBe('done');
    expect(enEnd?.turns).toBe(2);
    expect(enEnd?.sessionId).toBe('sess-en-cap');
    expect(en.getStarts()).toBe(2);

    expect(childHarnessReplyIsInterim('도구 호출 상한에 닿아 여기서 멈춥니다')).toBe(true);
    expect(childHarnessReplyIsInterim('tool budget exhausted')).toBe(true);
  });

  test('genuine failure stays END blocked and does not trigger CONTINUE', async () => {
    const genuine = makeFakeDriver(
      [
        'CHILD_HARNESS_END blocked missing credentials',
        'CHILD_HARNESS_END done PR #99999 should never run',
      ],
      'sess-genuine-fail',
    );
    const spawned = await genuine.driver.spawn({ goal: 'genuine fail cell', owner: 'test', params: { repo: genuine.repo, runtime: 'eln' } }, genuine.policy, () => {});
    const cleaned = await genuine.driver.cleanup!(spawned.ref, genuine.policy);
    const end = genuine.driver.end(spawned.ref);

    expect(end?.state).toBe('blocked');
    expect(end?.reason).toBe('missing credentials');
    expect(end?.turns).toBe(1);
    expect(genuine.getStarts()).toBe(1);
    expect((cleaned.kept ?? []).length).toBe(1);

    const historical = await continueChildHarness({
      goal: 'historical mention cell',
      policy: { continueCap: 2, argv: ['eln', 'agent', '--json', '{goal}'] },
      run: async () => ({
        out: JSON.stringify({
          sessionId: 'sess-hist',
          reply: 'Earlier: 도구 사용 예산 소진\nCHILD_HARNESS_END blocked waiting for owner approval',
        }),
        exitCode: 0,
      }),
    });
    expect(historical.state).toBe('blocked');
    expect(historical.reason).toBe('waiting for owner approval');
    expect(historical.turns).toBe(1);
  });

  test('normal completion finishes as done in 1 turn without CONTINUE and records reproduction metadata', async () => {
    const head = gitHead();
    expect(head.length).toBe(40);

    const normal = makeFakeDriver(
      ['CHILD_HARNESS_END done PR #42903 opened'],
      'sess-normal-done',
    );
    const spawned = await normal.driver.spawn({ goal: 'normal done cell', owner: 'test', params: { repo: normal.repo, runtime: 'eln' } }, normal.policy, () => {});
    const cleaned = await normal.driver.cleanup!(spawned.ref, normal.policy);
    const end = normal.driver.end(spawned.ref);

    expect(childHarnessEndState('CHILD_HARNESS_END done PR #42903 opened')).toBe('done');
    expect(end?.state).toBe('done');
    expect(end?.turns).toBe(1);
    expect(normal.getStarts()).toBe(1);
    expect(cleaned.removed.length).toBe(1);

    const record = {
      head,
      commands: [
        'bun test test/harness-toolcap-blocked.test.ts',
        'bun bin/elanous.mjs --test sim run harness/CHILD-HARNESS-TOOLCAP-BLOCKED --cell CHILD-HARNESS-TOOLCAP-BLOCKED',
      ],
      results: {
        toolCapResumedState: 'done',
        genuineFailureState: 'blocked',
        normalCompletionState: end?.state ?? null,
      },
    };
    expect(record.results).toEqual({
      toolCapResumedState: 'done',
      genuineFailureState: 'blocked',
      normalCompletionState: 'done',
    });
  });
});
