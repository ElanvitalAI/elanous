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
import { loadShipToHqPolicy } from '../src/worker/capsule-ship-to-hq.js';
import { HARNESS_POLICY_ENV } from '../src/self-implement/harness-policy.js';
import { loadWorkerFleetPolicy } from '../src/worker/fleet.js';

/** What a done line owes next to its PR (doneArtifactGap): the pushed commit and the check result. */
const DELIVERED = `sha ${'0123456789'.repeat(4)} receipt /sim/receipt.json`;

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function gitHead(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), encoding: 'utf8' }).trim();
}

/** `ship`: a capsule without GitHub access, whose change HQ delivers · its `git status` output. */
function makeFakeDriver(replies: readonly string[], sessionId: string, ship?: { changed: string }) {
  const hq = ship ? { ...loadShipToHqPolicy(join(import.meta.dir, '../graphs/policies/worker-fleet.yaml')), from: 'eln', runtime: 'eln' } : null;
  const repo = mkdtempSync(join(tmpdir(), 'toolcap-blocked-'));
  tempDirs.push(repo);
  let starts = 0;
  const argvs: string[][] = [], told: string[] = [];
  const host: ChildHarnessHost = {
    git(_cwd, args) {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      if (ship && args[0] === 'status') return ship.changed;
      if (ship && args[0] === 'rev-list') return '0\n';
      return args[0] === 'rev-parse' ? '0123456789abcdef0123456789abcdef01234567\n' : '';
    },
    start(argv, _cwd, env) {
      argvs.push([...argv]);
      told.push(env[HARNESS_POLICY_ENV] ?? '');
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
    shipToHqPolicy: hq,
    ...(hq ? { env: { [hq.env]: hq.value }, spotCheckpointPolicy: null } : {}),
  });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  return { driver, policy, repo, argvs, told, getStarts: () => starts };
}

describe('CHILD-HARNESS-TOOLCAP-BLOCKED', () => {
  test('tool-limit exhaustion is classified as interim and CONTINUE resumes the same session to done', async () => {
    const ko = makeFakeDriver(
      [
        '도구 사용 예산 소진으로 도구 호출 중단\nCHILD_HARNESS_END blocked 도구 한도에 닿아 중단',
        `CHILD_HARNESS_END done PR #42901 ${DELIVERED}`,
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
        `CHILD_HARNESS_END done PR #42902 ${DELIVERED}`,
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

  test('a body whose change HQ delivers is not asked for a PR, a pushed commit or a receipt, and still owes a change', async () => {
    const run = async (changed: string) => {
      const d = makeFakeDriver(['CHILD_HARNESS_END done fixed and committed', 'CHILD_HARNESS_END done really', 'CHILD_HARNESS_END done really'], 'sess-ship', { changed });
      const s = await d.driver.spawn({ goal: 'ship cell', owner: 'test', params: { repo: d.repo, runtime: 'eln' } }, d.policy, () => {});
      await d.driver.cleanup!(s.ref, d.policy);
      return { end: d.driver.end(s.ref), told: d.told, starts: d.getStarts() };
    };
    const good = await run(' M a.ts\n');
    expect([good.end?.state, good.starts]).toEqual(['done', 1]);
    expect(good.told[0]).toContain('CHILD_HARNESS_END done');
    expect(good.told[0]).not.toMatch(/pushed commit|receipt|PR #/u);
    const empty = await run('');
    expect(empty.end?.state).toBe('blocked');
    expect(empty.end?.reason).toContain('no commit and no changed file to ship');
  });

  test('genuine failure stays END blocked and does not trigger CONTINUE', async () => {
    const genuine = makeFakeDriver(
      [
        'CHILD_HARNESS_END blocked decision: «The account owner decides which credentials this cell may use.»',
        'CHILD_HARNESS_END done PR #99999 should never run',
      ],
      'sess-genuine-fail',
    );
    const spawned = await genuine.driver.spawn({ goal: 'genuine fail cell. The account owner decides which credentials this cell may use.', owner: 'test', params: { repo: genuine.repo, runtime: 'eln' } }, genuine.policy, () => {});
    const cleaned = await genuine.driver.cleanup!(spawned.ref, genuine.policy);
    const end = genuine.driver.end(spawned.ref);

    expect(end?.state).toBe('blocked');
    expect(end?.reason).toBe('blocked on decision: The account owner decides which credentials this cell may use.');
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
      [`CHILD_HARNESS_END done PR #42903 ${DELIVERED}`],
      'sess-normal-done',
    );
    const spawned = await normal.driver.spawn({ goal: 'normal done cell', owner: 'test', params: { repo: normal.repo, runtime: 'eln' } }, normal.policy, () => {});
    const cleaned = await normal.driver.cleanup!(spawned.ref, normal.policy);
    const end = normal.driver.end(spawned.ref);

    expect(childHarnessEndState(`CHILD_HARNESS_END done PR #42903 ${DELIVERED}`)).toBe('done');
    expect(end?.state).toBe('done');
    expect(end?.turns).toBe(1);
    expect(normal.getStarts()).toBe(1);
    expect(cleaned.removed.length).toBe(1);
    // The body is told before its first turn what a done line must name, so a finished body is not called again for it.
    expect(normal.told[0]).toContain('CHILD_HARNESS_END done PR #<number> sha <pushed commit> receipt');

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
