// src/autopilot/runner.test.ts
//
// ROADMAP-elanous-builtin-autopilot-cascade §MB-1 — AcpTurnRunner adapter
// unit tests. Verifies the wrapper forwards prompt / cancel to the
// underlying AcpAgent with the correct sessionId binding.

import { describe, test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { harnessQueuePath, harnessQueueReceiptPath, listHarnessQueue, type QueueItem } from '../harness/harness-queue.js';
import { writeHarnessQueueReceipt } from '../harness/harness-queue-child.js';
import { evaluateLaunchPreflight, renderLaunchPreflight } from '../self-dev/launch-preflight.js';
import { parseAskTargetPathHintsResult } from '../self-dev/launch-preflight-text.js';
import { contractDocumentBlock, contractFromDocument, type GoalContract } from '../kit/goal-contract/index.js';
import { principlesDoor } from '../kit/principles-lint/live.js';
import { launchRequestId } from '../execution-loop/launch-gate.js';
import { AcpTurnRunner, prFilesOnBase, prRebuildSay, queuePrRebuild, rebuildFailureReason, rebuildQueueOutcome, rebuildRetryPolicy } from './runner.js';
import type { AcpAgent } from '../acp/client.js';
import type {
  ContentBlock,
  SessionId,
  SessionUpdate,
} from '@agentclientprotocol/sdk';

interface AgentCall {
  method: 'prompt' | 'cancel';
  sessionId: SessionId;
  blocks?: ContentBlock[];
}

function makeRecordingAgent(opts: {
  stopReason?: 'end_turn' | 'cancelled' | 'max_tokens';
  updates?: SessionUpdate[];
}): { agent: AcpAgent; calls: AgentCall[] } {
  const calls: AgentCall[] = [];
  const agent = {
    async prompt(
      sessionId: SessionId,
      blocks: ContentBlock[],
      onUpdate: (u: SessionUpdate) => void,
    ): Promise<{ stopReason: 'end_turn' | 'cancelled' | 'max_tokens' }> {
      calls.push({ method: 'prompt', sessionId, blocks });
      for (const u of opts.updates ?? []) onUpdate(u);
      return { stopReason: opts.stopReason ?? 'end_turn' };
    },
    async cancel(sessionId: SessionId): Promise<void> {
      calls.push({ method: 'cancel', sessionId });
    },
  } as unknown as AcpAgent;
  return { agent, calls };
}

describe('AcpTurnRunner', () => {
  test('prompt() forwards sessionId + blocks + onUpdate to the agent', async () => {
    const { agent, calls } = makeRecordingAgent({
      updates: [
        {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'hello' },
        } as unknown as SessionUpdate,
      ],
    });
    const runner = new AcpTurnRunner(agent, 'sid-runner-1' as SessionId);
    const seen: SessionUpdate[] = [];
    const blocks: ContentBlock[] = [{ type: 'text', text: 'mission' }];

    const result = await runner.prompt(blocks, (u) => seen.push(u));

    expect(result.stopReason).toBe('end_turn');
    expect(seen).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('prompt');
    expect(calls[0].sessionId).toBe('sid-runner-1');
    expect(calls[0].blocks).toBe(blocks);
  });

  test('cancel() forwards sessionId to the agent', async () => {
    const { agent, calls } = makeRecordingAgent({});
    const runner = new AcpTurnRunner(agent, 'sid-runner-2' as SessionId);

    await runner.cancel();

    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('cancel');
    expect(calls[0].sessionId).toBe('sid-runner-2');
  });

  test('stopReason=cancelled propagates from agent', async () => {
    const { agent } = makeRecordingAgent({ stopReason: 'cancelled' });
    const runner = new AcpTurnRunner(agent, 'sid-runner-3' as SessionId);

    const result = await runner.prompt([], () => {});

    expect(result.stopReason).toBe('cancelled');
  });

  test('each runner instance binds its own sessionId', async () => {
    const { agent, calls } = makeRecordingAgent({});
    const a = new AcpTurnRunner(agent, 'sid-A' as SessionId);
    const b = new AcpTurnRunner(agent, 'sid-B' as SessionId);

    await a.cancel();
    await b.cancel();
    await a.prompt([], () => {});

    expect(calls.map((c) => `${c.method}:${c.sessionId}`)).toEqual([
      'cancel:sid-A',
      'cancel:sid-B',
      'prompt:sid-A',
    ]);
  });
});

test('a rebuild queues the common authoring door once per repository and source PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-queue-'));
  try {
    const target = { repo: 'fixture/one', cwd: root };
    const policy = { base: 'main', seat: 'OP' };
    const files = ['src/autopilot/runner.ts'];
    const onBase = { onBase: (paths: readonly string[]) => paths };
    const first = await queuePrRebuild({ number: 12, head: 'first-head', files }, target, policy, root, onBase);
    const second = await queuePrRebuild({ number: 12, head: 'second-head', files }, target, policy, root, onBase);
    expect(second.id).not.toBe(first.id);
    expect(second.existing).toBe(false);
    await queuePrRebuild({ number: 12, head: 'other-head', files }, { ...target, repo: 'fixture/two' }, policy, root, onBase);
    const rows = listHarnessQueue({ root });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.input).toContain('second-head');
    const args = rows[0]!.launchArgs!;
    expect(args.slice(0, 2)).toEqual(['harness', 'ask']);
    expect(args).toContain('--whole');
    expect(args.slice(args.indexOf('--substrate'), args.indexOf('--substrate') + 2)).toEqual(['--substrate', 'fleet']);
    const goal = readFileSync(args[2]!, 'utf8');
    expect(goal).toContain('second-head');
    expect(() => principlesDoor('goal', { subject: 'goal', id: 'fixture', evidenceTags: [], goalText: goal, contract: contractFromDocument(goal) }, { warn: () => {} })).not.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent processes reconcile the same current rebuild once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-concurrent-'));
  try {
    const script = `import { queuePrRebuild } from ${JSON.stringify(join(import.meta.dir, 'runner.ts'))};
      await queuePrRebuild({ number: 42, head: 'current', files: ['src/x.ts'], mustFix: ['current defect'] },
        { repo: 'fixture/concurrent', cwd: ${JSON.stringify(root)} }, { base: 'main', seat: 'OP' },
        ${JSON.stringify(root)}, { onBase: paths => paths });`;
    const children = [Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' }),
      Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' })];
    const exits = await Promise.all(children.map(child => child.exited));
    expect(exits).toEqual([0, 0]);
    const rows = listHarnessQueue({ root });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.input).toContain('current defect');
    expect(rows[0]?.input).toContain('head current');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('PR-REBUILD-SAY-TARGET-PATHS', () => {
  const policy = { base: 'main', seat: 'OP' };

  test('the say names the PR-own files: on-base files as 대상 경로 (preflight ≥ 1) · PR-only files as 신설', () => {
    const files = ['src/autopilot/runner.ts', 'src/autopilot/new-thing.ts', 'src/land-graph/repair-run.ts'];
    const say = prRebuildSay({ number: 7, head: 'h', files }, policy, paths => paths.filter(p => !p.includes('new-thing')));
    const [first, second] = say.split('\n');
    expect(first).toBe('대상 경로: src/autopilot/runner.ts · src/land-graph/repair-run.ts');
    expect(second).toBe('신설: src/autopilot/new-thing.ts');
    expect(say).toContain('Rebuild the intent of PR #7 at head h');
    const parsed = parseAskTargetPathHintsResult(say);
    expect(parsed.paths).toEqual(['src/autopilot/runner.ts', 'src/land-graph/repair-run.ts']);
    expect(parsed.rejected).toEqual([]);
  });

  test('the policy cap bounds the named paths and says how many were left out', () => {
    const files = Array.from({ length: 5 }, (_, i) => `src/a${i}.ts`);
    const say = prRebuildSay({ number: 8, head: 'h', files }, { ...policy, maxTargetPaths: 2 }, paths => paths);
    expect(say.split('\n')[0]).toBe('대상 경로: src/a0.ts · src/a1.ts');
    expect(say).toContain('PR-own files 2 of 5 named');
  });

  test('no PR-own file on the base (or no file list) refuses instead of queueing a say the preflight would refuse', async () => {
    expect(() => prRebuildSay({ number: 9, head: 'h', files: [] }, policy, paths => paths)).toThrow('target paths');
    expect(() => prRebuildSay({ number: 9, head: 'h', files: ['src/only-new.ts'] }, policy, () => [])).toThrow('target paths');
    const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-nofiles-'));
    try {
      await expect(queuePrRebuild({ number: 9, head: 'h' }, { repo: 'fixture/one', cwd: root }, policy, root, { onBase: paths => paths })).rejects.toThrow('target paths');
      expect(listHarnessQueue({ root })).toHaveLength(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a failed launch (retryable) queues a fresh row under the same key · a pending or finished-ok row does not', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-retry-'));
    try {
      const target = { repo: 'fixture/one', cwd: root };
      const pr = { number: 12, head: 'h', files: ['src/autopilot/runner.ts'] };
      const q = () => queuePrRebuild(pr, target, policy, root, { onBase: paths => paths });
      const first = await q();
      const finish = (id: string, launchId: string, exitCode: number) => {
        const rows = JSON.parse(readFileSync(harnessQueuePath(root), 'utf8')) as QueueItem[];
        writeFileSync(harnessQueuePath(root), JSON.stringify(rows.map(r => r.id === id ? { ...r, status: 'finished', launchId } : r)));
        writeHarnessQueueReceipt(harnessQueueReceiptPath(root, launchId), 'finished', exitCode);
      };
      finish(first.id, 'hq-00000000-0000-4000-8000-000000000001', 1);
      const second = await q();
      expect(second.existing).toBe(false);
      expect(second.id).not.toBe(first.id);
      expect(await q()).toEqual({ id: second.id, existing: true });
      finish(second.id, 'hq-00000000-0000-4000-8000-000000000002', 0);
      expect(await q()).toEqual({ id: second.id, existing: true });
      expect(listHarnessQueue({ root })).toHaveLength(2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('prFilesOnBase on a real git tree: a nested base file is on base · a PR-only file and a directory path are not · a bad ref throws', () => {
    const repo = mkdtempSync(join(tmpdir(), 'pr-rebuild-git-'));
    try {
      const git = (args: string[]) => {
        const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
        return { status: r.status, stdout: r.stdout ?? '' };
      };
      git(['init', '-q', '-b', 'main']);
      mkdirSync(join(repo, 'src', 'autopilot'), { recursive: true });
      writeFileSync(join(repo, 'src', 'autopilot', 'runner.ts'), 'x\n');
      writeFileSync(join(repo, 'top.ts'), 'y\n');
      git(['add', '-A']);
      expect(git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'base']).status).toBe(0);
      const files = ['src/autopilot/runner.ts', 'src/autopilot/new-only.ts', 'top.ts', 'src/autopilot'];
      expect(prFilesOnBase(git, 'main', files)).toEqual(['src/autopilot/runner.ts', 'top.ts']);
      const say = prRebuildSay({ number: 3, head: 'h', files: files.slice(0, 3) }, policy, paths => prFilesOnBase(git, 'main', paths));
      expect(say.split('\n').slice(0, 2)).toEqual(['대상 경로: src/autopilot/runner.ts · top.ts', '신설: src/autopilot/new-only.ts']);
      expect(() => prFilesOnBase(git, 'no-such-ref', files)).toThrow('ls-tree failed');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('rebuildRetryPolicy: the shipped values parse · a missing or malformed knob throws instead of silently uncapping or disabling', () => {
    const ok = { base: 'main', seat: 'OP', max_target_paths: 20, retry_max_attempts: 3, retry_backoff_minutes: 30, substrate: 'fleet', minutes: 90 };
    expect(rebuildRetryPolicy(ok)).toEqual({ maxTargetPaths: 20, substrate: 'fleet', minutes: 90, retry: { maxAttempts: 3, backoffMinutes: 30 } });
    for (const bad of [{ max_target_paths: undefined }, { max_target_paths: 2.5 }, { retry_max_attempts: 0 }, { retry_max_attempts: 'x' }, { retry_backoff_minutes: -1 }, { retry_backoff_minutes: undefined }, { substrate: 'local' }, { minutes: undefined }]) {
      expect(() => rebuildRetryPolicy({ ...ok, ...bad })).toThrow('repair_lane.rebuild.');
    }
    expect(() => rebuildRetryPolicy(undefined)).toThrow('repair_lane.rebuild.');
  });
});

test('fleet acceptance stays pending until the matching goal fails, then the next attempt has a new identity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-fleet-outcome-'));
  try {
    const pr = { number: 17, head: 'source-head', files: ['src/autopilot/runner.ts'] };
    const q = () => queuePrRebuild(pr, { repo: 'fixture/rebuild', cwd: root }, { base: 'main', seat: 'OP' }, root, { onBase: paths => paths });
    const first = await q();
    const row = listHarnessQueue({ root }).find(r => r.id === first.id)!;
    const goal = readFileSync(row.launchArgs![2]!, 'utf8');
    const launchId = 'hq-00000000-0000-4000-8000-000000000003';
    const rows = listHarnessQueue({ root });
    writeFileSync(harnessQueuePath(root), JSON.stringify(rows.map(r => r.id === first.id ? { ...r, status: 'finished', launchId } : r)));
    writeHarnessQueueReceipt(harnessQueueReceiptPath(root, launchId), 'finished', 0);
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const fleet = (status: string) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { fixture: { correlation: row.idempotencyKey, goal, status } } }));
    fleet('placed');
    expect(rebuildQueueOutcome(first.id, root)).toBe('pending');
    expect((await q()).id).toBe(first.id);
    fleet('failed');
    expect(rebuildQueueOutcome(first.id, root)).toBe('retryable');
    writeFileSync(join(root, 'harness', `${first.id}.log`), 'fleet placement refused: no capacity\n');
    expect(rebuildFailureReason(first.id, root)).toContain('fleet placement refused: no capacity');
    const second = await q();
    expect(second.id).not.toBe(first.id);
    const nextGoal = readFileSync(listHarnessQueue({ root }).find(r => r.id === second.id)!.launchArgs![2]!, 'utf8');
    expect(launchRequestId(nextGoal)).not.toBe(launchRequestId(goal));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a source contract is carried into the rebuild goal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-contract-'));
  try {
    const proof = { kind: 'sim', ref: 'supervisors/REBUILD-SOURCE-PROOF', status: 'new' } as const;
    const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'Source behavior remains available', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'Missing input is rejected', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Send missing input', proof: { kind: 'synthetic', ref: 'eln sim run supervisors/REBUILD-SOURCE-PROOF', status: 'new' } }] };
    await queuePrRebuild({ number: 18, head: 'head', files: ['src/autopilot/runner.ts'], body: contractDocumentBlock(contract) },
      { repo: 'fixture/rebuild', cwd: root }, { base: 'main', seat: 'OP' }, root, { onBase: paths => paths });
    const goal = readFileSync(listHarnessQueue({ root })[0]!.launchArgs![2]!, 'utf8');
    expect(contractFromDocument(goal)).toEqual({ value: contract });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rebuild preflight sees targets added after the local main checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-rebuild-stale-main-'));
  try {
    const git = (args: string[]) => {
      const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result;
    };
    git(['init', '-b', 'main']);
    const commit = (message: string) => git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', message]);
    writeFileSync(join(root, 'README.md'), 'baseline');
    git(['add', 'README.md']);
    commit('old main');
    const old = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['switch', '--detach']);
    writeFileSync(join(root, 'target.ts'), 'export {};');
    git(['add', 'target.ts']);
    commit('upstream target');
    const baseCommit = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['update-ref', 'refs/remotes/origin/main', baseCommit]);
    git(['switch', 'main']);

    const opts = { baseCommit };
    const stateRoot = join(root, 'state');
    await queuePrRebuild({ number: 1, head: 'fixture', files: ['target.ts'] },
      { repo: 'fixture/rebuild', cwd: root }, { base: 'main', seat: 'OP' }, stateRoot, opts);
    const [row] = listHarnessQueue({ root: stateRoot });
    const result = evaluateLaunchPreflight({
      paths: parseAskTargetPathHintsResult(row!.input).paths,
      declaredPathsRoot: row!.launchCwd,
      openPrs: [], unfinishedRuns: [], liveRunWindowMs: 0,
    });
    expect(renderLaunchPreflight(result)).toContain('대상 경로 1개 · 실재하지 않음 0개: target.ts');
    expect(git(['rev-parse', 'main']).stdout.trim()).toBe(old);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rebuild queue carries original head open core findings verbatim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-core-'));
  try {
    await queuePrRebuild({ number: 71, head: 'source-head', files: ['a.ts'], mustFix: ['first defect\nwith detail', 'second defect', '  ', 'second defect'] },
      { repo: 'fixture/core', cwd: root }, { base: 'main', seat: 'OP' }, root, { onBase: paths => paths });
    const say = listHarnessQueue({ root })[0]!.input;
    expect(say).toContain('first defect\nwith detail');
    expect(say.split('second defect')).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
