import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { idempotentCreateCardForRun, writeTaskCards, type TaskCard } from './task-hand.js';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { GRAPH_SPECS } from '../self-implement/graph-templates.js';
import type { GraphOverlaySpec } from '../self-implement/graph-overlay-yaml.js';
import { setJourneyOverlaysForTesting } from '../self-dev/graph-journey-route.js';
import { superviseRun, type SupervisorJobResult, type SupervisorStopReason } from '../self-dev/run-supervisor.js';
import { executeNextAction } from './actions.js';
import type { Checklist } from '../release-loop/checklist.js';
import { defaultPrFiles, prRepositoryFromUrl, productionGreenSweep, recordTaskAgentShadowMove, replayRemoteCardMoves, REMOTE_CARD_MOVE_PENDING, selectDeliveryCandidates, shadowJudgeInput } from './shadow.js';
import type { RunLedgerEntry } from '../self-implement/run-ledger.js';
import { knownGithubCaller } from '../../test/known-github-caller.js';

knownGithubCaller();

const job = (over: Partial<SupervisorJobResult> = {}): SupervisorJobResult =>
  ({ taskId: 't', feature: 'feature ask', status: 'done', ...over }) as SupervisorJobResult;

const SAMPLES: Array<[SupervisorStopReason, SupervisorJobResult[], string, string | null, string | null]> = [
  ['converged', [job({ prNumber: 7, merged: true })], 'propose-green', 'green', null],
  ['needs-human', [job({ prNumber: 8 })], 'review', 'review', null],
  ['harvestable-awaiting-human', [job({ harvestable: true, branch: 'self-impl/x' })], 'review', 'review', null],
  ['no-progress', [job()], 'narrow-relaunch', 'retry', 'narrow'],
  ['provider-exhausted', [job()], 'wait-retry', 'retry', 'wait'],
  ['step-timeout', [job()], 'wait-retry', 'retry', 'wait'],
  ['handed-off-to-salvage', [job({ salvage: 'launched' })], 'salvage-relaunch', 'retry', 'salvage'],
  ['max-rounds', [job()], 'decision-card', 'decision', null],
];

const noSweep = async () => ({ pending: 0, merged: 0 }) as never;

function deliveryFixture() {
  const root = mkdtempSync(join(tmpdir(), 'task-delivery-'));
  const worktree = join(root, 'worktree');
  const target = join(root, 'target');
  mkdirSync(worktree);
  execFileSync('git', ['init', '-q', worktree]);
  writeFileSync(join(worktree, 'report.md'), '# 조사\n출처 https://one.example/report https://two.example/report\n## 반대 근거\n다른 해석');
  writeFileSync(join(worktree, 'image.png'), 'png');
  const card = { id: 't', text: 'research', createdAt: '', status: 'launched' as const, history: [], completion: 'research-report' as const, project: { target } };
  return { worktree, target, card };
}

describe('TASK-AGENT-SHADOW — 멈춤 확정 → 판단부 → 실행부(shadow)', () => {
  test('GREEN-FROM-LEDGER-FU: production shadow entry emits would-green and never writes the checklist', async () => {
    const mergeSha = 'c'.repeat(40);
    const mainSha = 'a'.repeat(40);
    const cell = { id: 'CELL-GREEN', title: 'green cell', status: 'yellow' as const,
      updatedAt: '2026-10-23T00:00:00.000Z', updatedBy: 'test' };
    const board: Checklist = { version: '0.2.37', released: '0.2.36', dev: '0.2.37', items: [cell], history: [] };
    const cards: TaskCard[] = [{ id: 'ta-green', text: 'feature ask', createdAt: '', status: 'done', history: [],
      checklistId: cell.id, checklistVersion: '0.2.37', pr: 4242 }];
    const writes: string[][] = [];
    const root = mkdtempSync(join(tmpdir(), 'green-sweep-shadow-'));
    const trafficPath = join(root, 'traffic.json');
    writeFileSync(trafficPath, JSON.stringify({ hold: [] }));
    const probeCommands: string[][] = [];
    const evidenceLine = `GREEN-FROM-LEDGER: PR #4242 merged ${mergeSha} · green · bound-card-merged`;
    try {
      const runtime = {
        readChecklist: (version: string) => { expect(version).toBe('0.2.37'); return board; },
        readCards: () => cards,
        trafficPath,
        run: async (command: string, args: string[]) => {
          probeCommands.push([command, ...args]);
          if (command === 'git' && args[0] === 'remote') return { stdout: 'git@github.com:joosung80/elanous-agent.git\n' };
          if (command === 'git' && args[0] === 'rev-parse') return { stdout: `${mainSha}\n` };
          if (command === 'git' && args[0] === 'ls-remote') return { stdout: `${mainSha}\trefs/heads/main\n` };
          if (command === 'git' && args[0] === 'merge-base') return { stdout: '' };
          if (command === 'gh') return { stdout: JSON.stringify({ number: 4242, state: 'MERGED', mergeCommit: { oid: mergeSha }, url: 'https://github.com/joosung80/elanous-agent/pull/4242' }) };
          throw new Error(`unexpected probe ${command} ${args.join(' ')}`);
        },
      };
      const out = await recordTaskAgentShadowMove({ runId: 'run-green', stopReason: 'converged', results: [job({
        ok: true, worktreePath: '/tmp/green-worktree', prNumber: 4242, merged: true,
      })] }, {
        env: {}, liveMoves: new Set(), readCard: () => cards[0], greenSweepRuntime: runtime,
        prFiles: async () => ['src/task-agent/actions.ts'], log: () => {},
        command: async (args) => { writes.push(args); return { status: 0, stdout: '' }; },
      });
      expect(out).toMatchObject({ move: 'propose-green', executorKind: 'green', executorResult: 'would-green' });
      expect(out.wouldDo).toContain(`would-green: ${evidenceLine}`);
      expect(probeCommands.some((args) => args[0] === 'git' && args[1] === 'ls-remote')).toBe(true);
      expect(probeCommands.some((args) => args[0] === 'gh' && args[1] === 'pr')).toBe(true);
      expect(writes).toEqual([]);

      const withoutRunCheckout = await recordTaskAgentShadowMove({ runId: 'run-green-no-worktree', stopReason: 'converged', results: [job({
        ok: true, prNumber: 4242, merged: true,
      })] }, {
        env: { ELANOUS_POD_NAME: 'test-pod', ELANOUS_TASK_CARD_ID: cards[0]!.id, ELANOUS_PARENT_RUN_ID: 'parent-run' },
        liveMoves: new Set(), readCard: () => ({ ...cards[0]!, runId: 'parent-run' }), greenSweepRuntime: runtime,
        prFiles: async () => ['src/task-agent/actions.ts'], log: () => {},
        command: async (args) => { writes.push(args); return { status: 0, stdout: '' }; },
      });
      expect(withoutRunCheckout).toMatchObject({ move: 'propose-green', executorKind: 'green', executorResult: 'refused' });
      expect(withoutRunCheckout.wouldDo).toContain('repository-unreadable');
      expect(writes).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('GREEN-FROM-LEDGER-FU production probe treats numeric merge-base exit 1 as non-ancestor', async () => {
    const mainSha = 'a'.repeat(40);
    const mergeSha = 'b'.repeat(40);
    const cell = { id: 'CELL-NON-ANCESTOR', title: 'green cell', status: 'yellow' as const,
      updatedAt: '2026-10-23T00:00:00.000Z', updatedBy: 'test' };
    const board: Checklist = { version: '0.2.37', released: '0.2.36', dev: '0.2.37', items: [cell], history: [] };
    const context = productionGreenSweep(cell.id, undefined, '/unused/state.json', '/repo', {
      readChecklist: () => board, readCards: () => [], trafficPath: '/missing/traffic.json',
      run: async (command, args) => {
        if (command === 'git' && args[0] === 'rev-parse') return { stdout: `${mainSha}\n` };
        if (command === 'git' && args[0] === 'ls-remote') return { stdout: `${mainSha}\trefs/heads/main\n` };
        if (command === 'git' && args[0] === 'merge-base') throw Object.assign(new Error('not ancestor'), { code: 1 });
        return { stdout: '' };
      },
    });
    expect(context).toBeDefined();
    await expect(context!.probe.ancestor(mergeSha)).resolves.toBe(false);
    await expect(context!.probe.repositoryMatches?.(42)).resolves.toBeNull();
    await expect(context!.probe.hold()).resolves.toBeNull();
  });

  test('PR file query repository is bound to the exact PR URL, never the current checkout', async () => {
    expect(prRepositoryFromUrl(77, 'https://github.com/owner/other-repo/pull/77')).toBe('owner/other-repo');
    expect(prRepositoryFromUrl(77, 'https://github.com/owner/other-repo/pull/78')).toBeUndefined();
    expect(prRepositoryFromUrl(77, undefined)).toBeUndefined();
    const commands: string[][] = [];
    expect(await defaultPrFiles(77, 'https://github.com/owner/other-repo/pull/77', async (args) => {
      commands.push([...args]); return 'docs/goals/GOAL-1.md\nsrc/x.ts\n';
    })).toEqual(['docs/goals/GOAL-1.md', 'src/x.ts']);
    expect(commands).toEqual([['pr', 'diff', '77', '--name-only', '-R', 'owner/other-repo']]);
  });
  test('goal-only PR은 review·green·재큐 없이 사유와 target diff 0을 런 원장에 남긴다', async () => {
    const card: TaskCard = { id: 'ta-goal-only', runId: 'run-goal-only', text: 'implement feature', createdAt: '', status: 'launched', history: [],
      pr: { number: 77, url: 'https://github.com/owner/bound-repo/pull/77' } };
    const entries: RunLedgerEntry[] = [];
    const queried: Array<[number, string | undefined]> = [];
    const deps = { readCard: () => card, env: {}, log: () => {}, liveMoves: new Set(['review', 'propose-green'] as const),
      prFiles: async (pr: number, url: string | undefined) => { queried.push([pr, url]); return ['docs/goals/GOAL-feature.md']; },
      queueMove: (entry: RunLedgerEntry) => { entries.push(entry); } };
    for (const [stopReason, merged] of [['needs-human', false], ['converged', true], ['no-progress', false]] as const) {
      const out = await recordTaskAgentShadowMove({ runId: 'run-goal-only', stopReason,
        results: [job({ taskId: card.id, ok: true, worktreePath: '/repo', prNumber: 77, merged })] }, deps);
      expect(out.move).toBe('wait');
      expect(out.executorKind).toBeNull();
      expect(out.liveMove).toBeUndefined();
    }
    expect(entries).toHaveLength(3);
    expect(queried).toEqual(Array(3).fill([77, 'https://github.com/owner/bound-repo/pull/77']));
    expect(entries[0]).toMatchObject({ event: 'task-agent-goal-only-pr', data: { pr: 77,
      paths: ['docs/goals/GOAL-feature.md'], targetDiff: 0, requeue: 'stopped' } });
    const mixed = await recordTaskAgentShadowMove({ runId: 'run-goal-only', stopReason: 'needs-human',
      results: [job({ taskId: card.id, ok: true, worktreePath: '/repo', prNumber: 78 })] }, {
      ...deps, prFiles: async () => ['docs/goals/GOAL-feature.md', 'src/feature.ts'],
    });
    expect(mixed.move).toBe('review');
  });
  test('새 파일만 종류별로 선택하고 caller 는 shadow 에서 복사 없이 경로를 남긴다', async () => {
    const { worktree, target, card } = deliveryFixture();
    expect(selectDeliveryCandidates(worktree, 'research-report')).toEqual(['report.md']);
    expect(selectDeliveryCandidates(worktree, 'artifact')).toEqual(['image.png', 'report.md']);
    for (const extension of ['html', 'pdf', 'pptx']) writeFileSync(join(worktree, `output.${extension}`), 'output');
    writeFileSync(join(worktree, 'unsupported.txt'), 'not deliverable');
    expect(selectDeliveryCandidates(worktree, 'content')).toEqual([
      'image.png', 'output.html', 'output.pdf', 'output.pptx', 'report.md',
    ]);
    writeFileSync(join(worktree, '.gitignore'), 'ignored/\n');
    mkdirSync(join(worktree, 'ignored'));
    writeFileSync(join(worktree, 'ignored', 'private.md'), 'not an output');
    mkdirSync(join(worktree, 'reports'));
    writeFileSync(join(worktree, 'reports', 'extra.md'), 'additional output');
    writeFileSync(join(worktree, 'tracked.md'), 'old');
    writeFileSync(join(worktree, 'tracked2.md'), 'old');
    execFileSync('git', ['-C', worktree, 'add', 'tracked.md', 'tracked2.md']);
    writeFileSync(join(worktree, 'tracked.md'), 'modified');
    expect(selectDeliveryCandidates(worktree, 'research-report')).toEqual(['report.md', join('reports', 'extra.md')]);
    let commands = 0;
    const out = await recordTaskAgentShadowMove({ runId: 'run-delivery', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => card, log: () => {}, env: {}, command: async () => { commands++; throw new Error('command called'); },
    });
    expect(out).toMatchObject({ move: 'wait', executorKind: 'deliver', executorResult: 'shadow', pr: null });
    expect(out.wouldDo).toContain(join(target, 'elanous-out', 't'));
    expect(commands).toBe(0);
    expect(existsSync(target)).toBe(false);
    const code = await recordTaskAgentShadowMove({ runId: 'run-delivery', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => ({ ...card, completion: 'code-pr' }), log: () => {}, env: {},
    });
    expect(code.move).toBe('wait');
    expect(code.executorResult).toBeNull();
    expect(code.wouldDo).toBeNull();
    expect(commands).toBe(0);
  });

  test('plain temporary folder is eligible as a new-output worktree', () => {
    const folder = mkdtempSync(join(tmpdir(), 'plain-report-'));
    writeFileSync(join(folder, 'report.md'), 'research report');
    expect(selectDeliveryCandidates(folder, 'research-report')).toEqual(['report.md']);
  });

  test('supervisor taskId differs from card id: unique launched feature resolves card without custom lookup', async () => {
    const { worktree, card, target } = deliveryFixture();
    // 운영 상태 파일(taskAgentStatePath)을 덮어쓰지 않는다 — 임시 statePath 를 주입한다.
    const statePath = join(mkdtempSync(join(tmpdir(), 'shadow-state-')), 'task-agent-actions.json');
    const unique = `research-${Date.now()}-${Math.random()}`;
    writeFileSync(statePath, JSON.stringify({ tasks: { 'ta-real': { ...card, id: 'ta-real', text: unique } } }));
    const out = await recordTaskAgentShadowMove({ runId: 'run-shadow', stopReason: 'converged', results: [job({ taskId: 'self-dev-other', feature: unique, ok: true, worktreePath: worktree })] }, { log: () => {}, statePath, env: {} });
    expect(out.executorKind).toBe('deliver');
    expect(out.wouldDo).toContain(join(target, 'elanous-out', 'ta-real'));
    expect(existsSync(target)).toBe(false);
  });

  test('card lookup order: taskId → unique runId (TA-LIVE-LAND-2) → unique feature; ambiguous runId does not guess', async () => {
    // 운영 상태 파일(taskAgentStatePath)을 덮어쓰지 않는다 — 임시 statePath 를 주입한다 · 상속 env 도 비운다(결정적).
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-run-card-')), 'task-agent-actions.json');
    const card = (id: string, runId: string, text: string): TaskCard => ({ id, runId, text, createdAt: '', status: 'launched', history: [] });
    const observations: Array<Record<string, unknown>> = [];
    const log = (_category: string, _event: string, data: Record<string, unknown>) => observations.push(data);
    const deps = { log, statePath: path, env: {} };
    writeFileSync(path, JSON.stringify({ tasks: { 'ta-run': card('ta-run', 'run-target', 'a different goal') } }));
    const input = { runId: 'run-target', stopReason: 'needs-human' as const, results: [job({ taskId: 'unknown', feature: 'unmatched', prNumber: 12 })] };
    await recordTaskAgentShadowMove(input, deps);
    expect(observations.at(-1)?.card).toBe('ta-run');
    writeTaskCards(path, [card('ta-direct', 'other', 'direct'), card('ta-feature', 'other2', 'unmatched')]);
    // 런 id 에 유일하게 묶인 카드가 발사 문장 일치보다 앞선다(main TA-LIVE-LAND-2 순서).
    await recordTaskAgentShadowMove(input, deps);
    expect(observations.at(-1)?.card).toBe('ta-run');
    await recordTaskAgentShadowMove({ ...input, results: [job({ taskId: 'ta-direct', feature: 'unmatched', prNumber: 12 })] }, deps);
    expect(observations.at(-1)?.card).toBe('ta-direct');
    writeTaskCards(path, [card('ta-run-two', 'run-target', 'different')]);
    // 런 id 가 둘에 묶이면 추측하지 않고 유일한 발사 문장으로 간다.
    await recordTaskAgentShadowMove(input, deps);
    expect(observations.at(-1)?.card).toBe('ta-feature');
    await recordTaskAgentShadowMove({ ...input, results: [job({ taskId: 'unknown', feature: 'no match', prNumber: 12 })] }, deps);
    expect(observations.at(-1)?.card).toBeNull();
  });

  test('Pod child run: judge fallback finds the run-owned card only through an exactly equal inherited ELANOUS_RUN_ID; a different value misses with a reason', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-env-run-')), 'task-agent-actions.json');
    const card: TaskCard = { id: 'ta-run-parent', runId: 'run-parent', text: 'adopted goal', createdAt: '', status: 'launched', history: [] };
    writeFileSync(path, JSON.stringify({ tasks: { [card.id]: card } }));
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const log = (_c: string, event: string, data: Record<string, unknown>) => events.push({ event, data });
    // 결과의 taskId·문장은 카드와 다르고 입력 runId 는 Pod 자식 것 — 성공한 결과(작업 트리)라 판단부 조회를 탄다.
    const input = { runId: 'run-child', stopReason: 'needs-human' as const, results: [job({ taskId: 'self-dev-x', feature: 'authored goal', ok: true, worktreePath: '/tmp/wt-env', prNumber: 12 })] };
    await recordTaskAgentShadowMove(input, { log, statePath: path, env: { ELANOUS_RUN_ID: 'run-parent' } });
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ card: 'ta-run-parent', completion: 'code-pr' });
    expect(events.some((entry) => entry.event === 'run-card-fallback-missed')).toBe(false);
    events.length = 0;
    await recordTaskAgentShadowMove(input, { log, statePath: path, env: { ELANOUS_RUN_ID: 'run-parent-2' } });
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ card: null, completion: null });
    const missed = events.filter((entry) => entry.event === 'run-card-fallback-missed');
    expect(missed).toHaveLength(1);
    expect(missed[0]!.data).toMatchObject({ runId: 'run-child', inheritedRunId: 'run-parent-2' });
    expect(String(missed[0]!.data.reason)).toContain('ELANOUS_RUN_ID run-parent-2: no card has this runId');
  });

  test('원격 Pod 카드 파일이 없어도 전달된 카드 id 로 미결 수를 런 원장에 보존하고 live 실행은 보류한다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-child-')), 'task-agent-actions.json');
    const queued: RunLedgerEntry[] = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run-child-1', stopReason: 'needs-human', results: [job({ taskId: 'orchestrator-task', feature: 'authored goal', prNumber: 26761 })] }, {
      statePath, env: { ELANOUS_POD_NAME: 'pod-a', ELANOUS_PARENT_RUN_ID: 'run-parent-1', ELANOUS_TASK_CARD_ID: 'ta-real-card' },
      liveMoves: new Set(['review']), queueMove: (entry) => queued.push(entry),
      log: (_c, event, data) => events.push({ event, data }),
    });
    expect(out.move).toBe('review');
    expect(out.liveMove).toBeUndefined();
    expect(events.find((event) => event.event === 'shadow-move')?.data).toMatchObject({ card: 'ta-real-card', cardBinding: 'pending', live: false });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ runId: 'run-child-1', event: REMOTE_CARD_MOVE_PENDING,
      data: { card: 'ta-real-card', parentRunId: 'run-parent-1', kind: 'review', pr: 26761, executorResult: 'shadow' } });
  });

  test('원격 Pod 의 카드 id 가 같아도 부모 runId 가 다른 현지 카드는 결선하지 않는다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-wrong-')), 'task-agent-actions.json');
    writeTaskCards(statePath, [{ id: 'ta-real-card', runId: 'run-other-parent', text: 'same goal', createdAt: '', status: 'launched', history: [] }]);
    const queued: RunLedgerEntry[] = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    await recordTaskAgentShadowMove({ runId: 'run-child-1', stopReason: 'needs-human', results: [job({ feature: 'same goal', prNumber: 26761 })] }, {
      statePath, env: { ELANOUS_POD_NAME: 'pod-a', ELANOUS_PARENT_RUN_ID: 'run-parent-1', ELANOUS_TASK_CARD_ID: 'ta-real-card' },
      liveMoves: new Set(['review']), queueMove: (entry) => queued.push(entry),
      log: (_c, event, data) => events.push({ event, data }),
    });
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ card: 'ta-real-card', cardBinding: 'pending', live: false });
    expect(queued).toHaveLength(1);
    expect(JSON.parse(await Bun.file(statePath).text()).tasks['ta-real-card'].history).toEqual([]);
  });

  test('원격 Pod 에 부모 runId 가 없으면 같은 id 의 현지 카드도 live 결선하지 않는다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-no-parent-')), 'task-agent-actions.json');
    writeTaskCards(statePath, [{ id: 'ta-real-card', runId: 'run-parent-1', text: 'same goal', createdAt: '', status: 'launched', history: [] }]);
    const queued: RunLedgerEntry[] = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run-child-1', stopReason: 'needs-human', results: [job({ feature: 'same goal', prNumber: 26761 })] }, {
      statePath, env: { ELANOUS_POD_NAME: 'pod-a', ELANOUS_TASK_CARD_ID: 'ta-real-card' },
      liveMoves: new Set(['review']), queueMove: (entry) => queued.push(entry), log: () => {},
    });
    expect(out.liveMove).toBeUndefined();
    expect(out.cardBinding).toBe('pending');
    expect(queued).toHaveLength(1);
    expect(queued[0]?.data).toMatchObject({ card: 'ta-real-card', parentRunId: null });
    expect(JSON.parse(await Bun.file(statePath).text()).tasks['ta-real-card'].history).toEqual([]);
  });

  test('원격 Pod 의 카드 id·부모 runId 가 현지 카드와 일치하면 결선해 카드 history 에 그림자 수를 기록한다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-match-')), 'task-agent-actions.json');
    writeTaskCards(statePath, [{ id: 'ta-bind-card', runId: 'run-parent-bind', text: 'a different card goal', createdAt: '', status: 'launched', history: [] }]);
    const queued: RunLedgerEntry[] = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run-child-bind', stopReason: 'needs-human', results: [job({ taskId: 'unknown-task', feature: 'unrelated child goal', prNumber: 26761 })] }, {
      statePath, env: { ELANOUS_POD_NAME: 'pod-a', ELANOUS_PARENT_RUN_ID: 'run-parent-bind', ELANOUS_TASK_CARD_ID: 'ta-bind-card' },
      liveMoves: new Set(['review']), queueMove: (entry) => queued.push(entry),
      log: (_c, event, data) => events.push({ event, data }),
    });
    expect(out.move).toBe('review');
    expect(out.cardBinding).not.toBe('pending');
    expect(queued).toHaveLength(0);
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ card: 'ta-bind-card' });
    const history = JSON.parse(await Bun.file(statePath).text()).tasks['ta-bind-card'].history;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ event: 'live-move', kind: 'review', pr: 26761, runId: 'run-child-bind' });
  });

  test('원격 카드 미결 수의 원장 기록 실패를 호출자에게 돌려준다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-queue-failed-')), 'task-agent-actions.json');
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run-child-1', stopReason: 'needs-human', results: [job({ prNumber: 26761 })] }, {
      statePath, env: { ELANOUS_POD_NAME: 'pod-a', ELANOUS_PARENT_RUN_ID: 'run-parent-1' },
      liveMoves: new Set(['review']), queueMove: () => { throw new Error('ledger unavailable'); },
      log: (_category, event, data) => events.push({ event, data }),
    });
    expect(out.cardBinding).toBe('queue-failed');
    expect(out.liveMove).toBeUndefined();
    expect(events.map(({ event }) => event)).toContain('card-binding-queue-failed');
    expect(events.find(({ event }) => event === 'shadow-move')?.data.cardBinding).toBe('queue-failed');
  });

  test('카드 ID 없는 원격 Pod 는 현지 문장·taskId 카드를 추정하지 않고 HQ 역조회 대기열로 보낸다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-no-id-')), 'task-agent-actions.json');
    writeTaskCards(statePath, [{ id: 'ta-stale-local', runId: 'run-child-1', text: 'same goal', createdAt: '', status: 'launched', history: [] }]);
    const queued: RunLedgerEntry[] = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const input = { runId: 'run-child-1', stopReason: 'needs-human' as const,
      results: [job({ taskId: 'ta-stale-local', feature: 'same goal', prNumber: 26761 })] };
    const remote = await recordTaskAgentShadowMove(input, {
      statePath, env: { ELANOUS_POD_NAME: 'pod-a', ELANOUS_PARENT_RUN_ID: 'run-parent-1' },
      liveMoves: new Set(['review']), queueMove: (entry) => queued.push(entry),
      log: (_c, event, data) => events.push({ event, data }),
    });
    expect(remote.liveMove).toBeUndefined();
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ card: null, cardBinding: 'pending', live: false });
    expect(queued[0]?.data).toMatchObject({ card: null, parentRunId: 'run-parent-1' });
    expect(JSON.parse(await Bun.file(statePath).text()).tasks['ta-stale-local'].history).toEqual([]);
    const local = await recordTaskAgentShadowMove(input, {
      statePath: join(mkdtempSync(join(tmpdir(), 'local-card-no-id-')), 'task-agent-actions.json'), env: {},
      liveMoves: new Set(['review']), log: () => {},
    });
    expect(local.liveMove).toMatchObject({ kind: 'review', executed: false, card: null, ok: false });
  });

  test('카드 ID 없는 원격 이동은 HQ 에서 부모 runId 로 역조회해 대상 카드 history 에 기록한다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-parent-replay-')), 'task-agent-actions.json');
    const cardId = 'ta-parent-fallback';
    const parentRunId = 'run-parent-fallback';
    const childRunId = 'run-child-fallback';
    writeTaskCards(statePath, [{ id: cardId, runId: parentRunId, parentHost: { host: 'wsl' },
      text: 'different parent goal', createdAt: '', status: 'launched', history: [] }]);
    const parent: RunLedgerEntry[] = [{ runId: parentRunId, event: 'pod-child-run', data: { childRunId } }];
    const child: RunLedgerEntry[] = [{ timestamp: '2026-10-12T12:03:00.000Z', runId: childRunId, event: REMOTE_CARD_MOVE_PENDING,
      data: { id: '00000000-0000-4000-8000-000000000004', card: null, parentRunId,
        kind: 'review', pr: 26761, detail: 'child goal differs from card text' } }];
    const evidence = { loadLedger: (id: string) => id === parentRunId ? parent : id === childRunId ? child : null,
      podFinishes: () => [] };
    expect(await replayRemoteCardMoves(cardId, statePath, evidence)).toBe(1);
    const history = JSON.parse(await Bun.file(statePath).text()).tasks[cardId].history;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ event: 'live-move', kind: 'review', pr: 26761, runId: childRunId });
  });

  test('HQ 는 원격 자식 미결 수를 부모 runId 간선으로 회수하며 중복 조회·다른 카드 id 를 거부한다', async () => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'remote-card-hq-')), 'task-agent-actions.json');
    const card: TaskCard = { id: 'ta-hq-card', runId: 'run-parent-1', parentHost: { host: 'wsl' },
      text: 'handed sentence', createdAt: new Date().toISOString(), status: 'launched', history: [] };
    writeTaskCards(statePath, [card]);
    const parent: RunLedgerEntry[] = [{ runId: card.runId!, event: 'pod-child-run', data: { childRunId: 'run-child-1' } }];
    const child: RunLedgerEntry[] = [
      { timestamp: '2026-10-12T12:00:00.000Z', runId: 'run-child-1', event: REMOTE_CARD_MOVE_PENDING,
        data: { id: '00000000-0000-4000-8000-000000000001', card: card.id, parentRunId: card.runId, kind: 'review', pr: 26761, detail: 'review needed' } },
      { timestamp: '2026-10-12T12:01:00.000Z', runId: 'run-child-1', event: REMOTE_CARD_MOVE_PENDING,
        data: { id: '00000000-0000-4000-8000-000000000002', card: 'ta-other-card', parentRunId: card.runId, kind: 'review', pr: 26762, detail: 'wrong card' } },
      { timestamp: '2026-10-12T12:02:00.000Z', runId: 'run-child-1', event: REMOTE_CARD_MOVE_PENDING,
        data: { id: '00000000-0000-4000-8000-000000000003', card: null, parentRunId: card.runId, kind: 'propose-land', pr: 26761, detail: 'runId fallback' } },
    ];
    const evidence = { loadLedger: (id: string) => id === card.runId ? parent : id === 'run-child-1' ? child : null,
      podFinishes: () => [] };
    expect(await replayRemoteCardMoves(card.id, statePath, evidence)).toBe(2);
    expect(await replayRemoteCardMoves(card.id, statePath, evidence)).toBe(0);
    const written = JSON.parse(await Bun.file(statePath).text()).tasks[card.id].history;
    expect(written.map((entry: { sourceId?: string }) => entry.sourceId)).toEqual([
      '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003',
    ]);
    expect(written[1]).toMatchObject({ event: 'live-move', kind: 'propose-land', executorResult: 'shadow', pr: 26761, runId: 'run-child-1' });
  });

  test('live caller delivers verified report with no PR', async () => {
    const { worktree, target, card } = deliveryFixture();
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const out = await recordTaskAgentShadowMove({ runId: 'run-live', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
        mode: 'live', readCard: () => card, log: () => {}, env: {}, command: async () => { throw new Error('commands forbidden'); },
      });
      const report = join(target, 'elanous-out', 't', 'report.md');
      expect(existsSync(report)).toBe(true);
      expect(out).toMatchObject({ move: 'propose-green', executorResult: 'done', pr: null, wouldDo: null });
      expect(log.mock.calls.some(call => call[0] === 'task-agent' && call[1] === 'deliver' &&
        (call[2] as { taskId: string; kind: string; files: string[]; evidenceOk: boolean }).taskId === 't' &&
        (call[2] as { files: string[]; evidenceOk: boolean }).files.includes(report) &&
        (call[2] as { evidenceOk: boolean }).evidenceOk === true)).toBe(true);
    } finally { log.mockRestore(); }
  });

  test('후보 0이면 wait 전달 후보 없음', async () => {
    const { worktree, card, target } = deliveryFixture();
    execFileSync('git', ['-C', worktree, 'add', 'report.md']);
    const out = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => card, log: () => {}, mode: 'live', env: {},
    });
    expect(out.move).toBe('wait');
    expect(out.reason).toBe('전달 후보 없음');
    expect(out.executorKind).toBeNull();
    expect(existsSync(target)).toBe(false);
  });

  test('completion absent or ok false preserves legacy judgement and never delivers', async () => {
    const { worktree, card, target } = deliveryFixture();
    for (const [overrides, completion] of [
      [{ ok: true, worktreePath: worktree }, undefined],
      [{ ok: false, worktreePath: worktree }, card.completion],
      [{ ok: true }, card.completion],
    ] as const) {
      const out = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job(overrides)] }, {
        readCard: () => ({ ...card, completion }), log: () => {}, mode: 'live',
      });
      expect(out.move).toBe('wait');
      expect(out.executorKind).toBeNull();
      expect(existsSync(target)).toBe(false);
    }
  });

  test('종료 어휘 8표본 → shadow-move 하나씩 · 실제 명령 0', async () => {
    const events: Array<Record<string, unknown>> = [];
    let commands = 0;
    for (const [stopReason, results, move, kind, variant] of SAMPLES) {
      const out = await recordTaskAgentShadowMove({ runId: `run-${stopReason}`, stopReason, results }, {
        log: (category, event, data) => { expect([category, event]).toEqual(['task-agent', 'shadow-move']); events.push(data); },
        command: async () => { commands++; return { status: 0, stdout: '' }; },
      });
      expect(out.move).toBe(move as never);
      expect(out.executorKind).toBe(kind as never);
      expect(out.variant).toBe(variant as never);
      expect(out.executorResult).toBe('shadow');
      expect(out.wouldDo).toStartWith(`would ${kind}${variant ? `:${variant}` : ''}`);
    }
    expect(events).toHaveLength(8);
    expect(events.map((e) => e.stopReason)).toEqual(SAMPLES.map(([s]) => s));
    expect(events.every((e) => typeof e.runId === 'string' && typeof e.reason === 'string')).toBe(true);
    expect(commands).toBe(0);
  });

  test('허용된 narrow-relaunch 는 주입된 부하 관문 아래 live 로 명령을 한 번 실행한다', async () => {
    const commands: string[][] = [];
    let loadChecks = 0;
    const out = await recordTaskAgentShadowMove({ runId: 'run-retry', stopReason: 'no-progress', results: [job()] }, {
      env: {}, readCard: () => undefined, log: () => {}, liveMoves: new Set(['narrow-relaunch']),
      loadGate: { loadMax: 2, load1: () => { loadChecks++; return 0.5; } },
      command: async (args) => { commands.push(args); return { status: 0, stdout: '' }; },
    });
    expect(out).toMatchObject({ move: 'narrow-relaunch', executorKind: 'retry', variant: 'narrow', executorResult: 'done' });
    expect(commands).toHaveLength(1);
    expect(commands[0]!.slice(0, 2)).toEqual(['harness', 'say']);
    expect(commands[0]![2]).toStartWith('feature ask');
    expect(loadChecks).toBe(1);
  });

  test('narrow·salvage liveMoves each take the graph next-move → dispatch edge only after a successful command', async () => {
    const edges: Array<Record<string, unknown>> = [];
    const off = debug.registerSink({ name: 'ta-terminal-next-move-edge-test', emit: (record) => {
      if (record.category === 'self-implement' && record.event === 'graph-edge-taken') edges.push(record.data as Record<string, unknown>);
    } });
    try {
      const commands: string[][] = [];
      for (const [stopReason, result, move] of [
        ['no-progress', job(), 'narrow-relaunch'],
        ['handed-off-to-salvage', job({ salvage: 'launched' }), 'salvage-relaunch'],
      ] as const) {
        const out = await recordTaskAgentShadowMove({ runId: `run-${move}`, stopReason, results: [result] }, {
          env: {}, readCard: () => undefined, log: () => {}, liveMoves: new Set([move]),
          loadGate: { loadMax: 2, load1: () => 0.5 },
          command: async (args) => { commands.push(args); return { status: 0, stdout: '' }; },
        });
        expect(out).toMatchObject({ move, executorResult: 'done' });
      }
      expect(commands).toHaveLength(2);
      expect(edges).toHaveLength(2);
      expect(edges.map((edge) => ({ label: edge.label, to: edge.to, taken: edge.taken, honored: edge.honored })))
        .toEqual([{ label: 'narrow-relaunch', to: 'dispatch', taken: 'dispatch', honored: true },
          { label: 'salvage-relaunch', to: 'dispatch', taken: 'dispatch', honored: true }]);
      const shadow = await recordTaskAgentShadowMove({ runId: 'run-shadow-retry', stopReason: 'no-progress', results: [job()] }, {
        env: {}, readCard: () => undefined, log: () => {}, liveMoves: new Set(),
        loadGate: { loadMax: 2, load1: () => 0.5 }, command: async () => { throw new Error('shadow command'); },
      });
      expect(shadow.executorResult).toBe('shadow');
      expect(edges).toHaveLength(2);
    } finally { off(); }
  });

  test('a graph overlay routing narrow-relaunch to stopped prevents its live command', async () => {
    const edge = GRAPH_SPECS['self-implement']!.edges.findIndex((item) => item.from === 'next-move');
    expect(edge).toBeGreaterThanOrEqual(0);
    const overlay: GraphOverlaySpec = { overlayId: 'test-next-move-stop', target: 'self-implement', stage: 'launch',
      appliesWhen: 'move == narrow-relaunch', patch: [{ op: 'replace', path: `/edges/${edge}/map/narrow-relaunch`, value: 'stopped' }] } as GraphOverlaySpec;
    setJourneyOverlaysForTesting([overlay]);
    try {
      let commands = 0;
      const out = await recordTaskAgentShadowMove({ runId: 'run-overlay-stop', stopReason: 'no-progress', results: [job()] }, {
        env: {}, readCard: () => undefined, log: () => {}, liveMoves: new Set(['narrow-relaunch']),
        loadGate: { loadMax: 2, load1: () => 0.5 }, command: async () => { commands++; return { status: 0, stdout: '' }; },
      });
      expect(out).toMatchObject({ move: 'narrow-relaunch', executorResult: 'shadow' });
      expect(commands).toBe(0);
    } finally { setJourneyOverlaysForTesting(undefined); }
  });

  test('loadGate 미주입은 narrow-relaunch 허용과 command 주입에도 shadow 로 둔다', async () => {
    const commands: string[][] = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run-retry', stopReason: 'no-progress', results: [job()] }, {
      env: {}, readCard: () => undefined, log: () => {}, liveMoves: new Set(['narrow-relaunch']),
      command: async (args) => { commands.push(args); return { status: 0, stdout: '' }; },
    });
    expect(out).toMatchObject({ move: 'narrow-relaunch', executorResult: 'shadow' });
    expect(out.wouldDo).toStartWith('would retry:narrow');
    expect(commands).toHaveLength(0);
  });

  test('liveMoves 에 없는 narrow-relaunch 는 관문과 command 가 있어도 shadow 로 둔다', async () => {
    const commands: string[][] = [];
    let loadChecks = 0;
    const out = await recordTaskAgentShadowMove({ runId: 'run-retry', stopReason: 'no-progress', results: [job()] }, {
      env: {}, readCard: () => undefined, log: () => {}, liveMoves: new Set(['wait-retry']),
      loadGate: { loadMax: 2, load1: () => { loadChecks++; return 0.5; } },
      command: async (args) => { commands.push(args); return { status: 0, stdout: '' }; },
    });
    expect(out).toMatchObject({ move: 'narrow-relaunch', executorResult: 'shadow' });
    expect(out.wouldDo).toStartWith('would retry:narrow');
    expect(commands).toHaveLength(0);
    expect(loadChecks).toBe(0);
  });

  test('PR 상태는 결과에 실린 값만 쓴다 — 병합이 아니면 OPEN · PR 없으면 비운다', () => {
    expect(shadowJudgeInput('converged', [job({ prNumber: 3, merged: true })])).toEqual({ stopReason: 'converged', pr: 3, prState: 'MERGED' });
    expect(shadowJudgeInput('converged', [job({ prNumber: 3 })])).toEqual({ stopReason: 'converged', pr: 3, prState: 'OPEN' });
    expect(shadowJudgeInput('no-progress', [job()])).toEqual({ stopReason: 'no-progress' });
  });

  test('G1 — must-fix 없는 no-progress 는 live 에서도 결정 카드가 아니라 좁힌 재발사 · wait-retry 는 대기 표지', async () => {
    const calls: string[][] = [];
    const deps = { mode: 'live', command: async (args: string[]) => { calls.push(args); return { status: 0, stdout: '' }; }, observe: () => {} };
    const base = { taskId: 'T', rationale: 'r', pr: 0, runId: 'run-9', original: 'verbatim ask', checklistId: '' };
    expect(await executeNextAction({ ...base, kind: 'retry', variant: 'narrow' }, deps)).toBe('done');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 2)).toEqual(['harness', 'say']);
    expect(calls[0]![2]).toStartWith('verbatim ask');
    expect(calls[0]![2]).toContain('Narrow relaunch');
    expect(calls.some((c) => c[0] === 'decisions')).toBe(false);
    expect(await executeNextAction({ ...base, kind: 'retry', variant: 'wait' }, deps)).toBe('waiting');
    expect(calls).toHaveLength(1);
  });

  test('G2 — 갈래마다 재발사 문면과 실패 칸이 다르다', async () => {
    const calls: string[][] = [];
    const failureCounts: Record<string, number> = {};
    const deps = { mode: 'live', failureCounts, command: async (args: string[]) => { calls.push(args); return { status: 1, stdout: '', stderr: 'x' }; }, observe: () => {} };
    const base = { taskId: 'T', rationale: 'r', pr: 0, runId: 'run-9', original: 'ask', checklistId: '', kind: 'retry' as const };
    for (const variant of ['narrow', 'salvage', 'alternative'] as const) await executeNextAction({ ...base, variant, salvageBranch: 'salvage/x' }, deps);
    expect(new Set(calls.map((c) => c[2])).size).toBe(3);
    expect(calls[1]![2]).toContain('salvage/x');
    expect(Object.keys(failureCounts).sort()).toEqual([
      JSON.stringify(['T', 'retry', 'alternative']),
      JSON.stringify(['T', 'retry', 'narrow']),
      JSON.stringify(['T', 'retry', 'salvage']),
    ].sort());
  });

  test('슈퍼바이저가 멈춤을 확정하면 기본 훅이 shadow-move 를 남긴다', async () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      await superviseRun({
        initial: [job({ stage: 'review-blocked', status: 'failed', salvage: 'launched' })],
        rerun: async (p) => p,
        sweepPendingMerges: noSweep,
        runStore: { runId: 'run-hook', dir: mkdtempSync(join(tmpdir(), 'task-agent-shadow-')) },
      });
      const shadow = log.mock.calls.filter((c) => c[0] === 'task-agent' && c[1] === 'shadow-move');
      expect(shadow).toHaveLength(1);
      expect(shadow[0]![2]).toMatchObject({ runId: 'run-hook', stopReason: 'handed-off-to-salvage', move: 'salvage-relaunch', executorKind: 'retry', executorResult: 'shadow' });
    } finally { log.mockRestore(); }
  });

  test('훅이 던져도 런의 결말은 같다', async () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const initial = [job({ stage: 'review-blocked', status: 'failed', salvage: 'launched' })];
      const opts = { initial, rerun: async (p: readonly SupervisorJobResult[]) => p, sweepPendingMerges: noSweep };
      const quiet = await superviseRun({ ...opts, taskAgentShadow: false });
      const sync = await superviseRun({ ...opts, taskAgentShadow: () => { throw new Error('boom'); } });
      const asyncThrow = await superviseRun({ ...opts, taskAgentShadow: async () => { throw new Error('boom'); } });
      expect(sync).toEqual(quiet);
      expect(asyncThrow).toEqual(quiet);
      expect(log.mock.calls.filter((c) => c[0] === 'task-agent' && c[1] === 'shadow-move-failed')).toHaveLength(2);
    } finally { log.mockRestore(); }
  });
});

describe('종결 종류를 판단부 입력·shadow-move 관측에 싣는다 (RFC-loop-agent-map §A4b③)', () => {
  test('shadowJudgeInput 은 completion 을 주면 싣고 안 주면 종전 입력 그대로', () => {
    expect(shadowJudgeInput('converged', [job()], 'ops-action')).toEqual({ stopReason: 'converged', completion: 'ops-action' });
    expect(shadowJudgeInput('converged', [job()], undefined)).toEqual({ stopReason: 'converged' });
  });

  test('파일 전달 밖 종류(ops-action)는 기본 손(«실행·조사»)의 확인 증거를 실제로 잰다 · code-pr 은 종전 문면', async () => {
    const { worktree, target, card } = deliveryFixture();
    const logged: Array<Record<string, unknown>> = [];
    const log = (_c: string, _e: string, data: Record<string, unknown>) => { logged.push(data); };
    // DEFAULT-HANDS — 실행 종결은 이제 저장소(`execution.jsonl`)의 실행 기록 ⊕ 되읽기를 실제로 잰다.
    // 근거가 아직 없으면 «기다림»이 아니라 «범위를 좁혀 재발사»다(사람 손 0 으로 다시 만든다).
    const ops = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => ({ ...card, completion: 'ops-action' }), log, env: {},
    });
    expect(ops.move).toBe('narrow-relaunch');
    expect(ops.reason).toContain(`확인 증거 미충족(${card.id})`);
    expect(ops.executorKind).toBe('retry');
    expect(logged.at(-1)).toMatchObject({ completion: 'ops-action' });
    // 근거를 남기면 같은 자리에서 종결 제안으로 바뀐다 — 배선이 «재고 있다»는 뜻이다.
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'execution.jsonl'), `{"id":"${card.id}","type":"execution"}\n{"id":"${card.id}","type":"readback"}\n`);
    const closedOps = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => ({ ...card, completion: 'ops-action' }), log, env: {},
    });
    expect(closedOps).toMatchObject({ move: 'propose-green', executorKind: 'green', executorResult: 'shadow' });
    const pr = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => ({ ...card, completion: 'code-pr' }), log, env: {},
    });
    expect(pr.reason).toBe('완주했으나 PR 병합 근거 대기');
    expect(logged.at(-1)).toMatchObject({ completion: 'code-pr' });
    // 카드를 안 본 경우 — 상속 ELANOUS_RUN_ID·기본 상태 파일(같은 프로세스의 다른 시험이 남긴 카드)에 기대지 않게 비운다.
    const emptyState = join(mkdtempSync(join(tmpdir(), 'shadow-no-card-')), 'task-agent-actions.json');
    await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'no-progress', results: [job()] }, { log, env: {}, statePath: emptyState });
    expect(logged.at(-1)).toMatchObject({ completion: null });
    const legacy = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      readCard: () => ({ ...card, completion: undefined }), log, env: {},
    });
    expect(legacy.reason).toBe('완주했으나 PR 병합 근거 대기');
    expect(logged.at(-1)).toMatchObject({ completion: 'code-pr' });
  });

  test('카드 조회 실패는 종결 종류 «미확인» — 관측에 unmeasured · reason 에 표지(수는 종전 판단 그대로)', async () => {
    const { worktree } = deliveryFixture();
    const logged: Array<Record<string, unknown>> = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run', stopReason: 'converged', results: [job({ ok: true, worktreePath: worktree })] }, {
      // HQ(비-Pod) 판단을 단언한다 — 게이트 Pod 의 ELANOUS_POD_NAME 이 새어 «원격 자식»으로 읽히지 않게 env 를 못 박는다(#28308 과 같은 원인).
      readCard: () => { throw new Error('state unreadable'); }, log: (_c, _e, data) => { logged.push(data); }, env: {},
    });
    expect(out.move).toBe('wait');
    expect(out.reason).toBe('완주했으나 PR 병합 근거 대기 · 종결 종류 미확인(카드 조회 실패)');
    expect(logged.at(-1)).toMatchObject({ completion: 'unmeasured' });
  });

  test('decision-card live 배선은 실제 실패 근거를 받은 카드에 한 번 올린다', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-decision-live-')), 'task-agent-actions.json');
    const card: TaskCard = { id: 'ta-decision', text: 'feature ask', createdAt: '', status: 'launched', runId: 'run-decision', history: [] };
    writeTaskCards(path, [card]);
    const raised: string[][] = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const out = await recordTaskAgentShadowMove({ runId: 'run-decision', stopReason: 'max-rounds', results: [job({
      status: 'failed', error: { code: 'implement-abort', message: 'child stopped after budget' }, reviewMustFix: ['missing contract'],
    })] }, {
      statePath: path, liveMoves: new Set(['decision-card']), env: {},
      live: { statePath: path, raiseDecision: async (args) => { raised.push(args); return { status: 0, stdout: '' }; } },
      log: (_category, event, data) => { events.push({ event, data }); },
    });
    expect(out.move).toBe('decision-card');
    expect(out.liveMove).toMatchObject({ kind: 'decision-card', card: 'ta-decision', executed: true, ok: true });
    expect(raised).toHaveLength(1);
    expect(raised[0]!.join(' ')).toContain('child stopped after budget');
    expect(raised[0]!.join(' ')).toContain('missing contract');
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ card: 'ta-decision', live: true, liveExecuted: true });
  });

  test('decision-card는 근거가 없으면 발신하지 않고 설정에 없으면 그림자 관측을 유지한다', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-decision-empty-')), 'task-agent-actions.json');
    writeTaskCards(path, [{ id: 'ta-decision-empty', text: 'feature ask', createdAt: '', status: 'launched', runId: 'run-empty', history: [] }]);
    const raised: string[][] = [];
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const input = { runId: 'run-empty', stopReason: 'max-rounds' as const, results: [job()] };
    const deps = { statePath: path, env: {}, live: { statePath: path, raiseDecision: async (args: string[]) => { raised.push(args); return { status: 0, stdout: '' }; } },
      log: (_category: string, event: string, data: Record<string, unknown>) => { events.push({ event, data }); } };
    const noEvidence = await recordTaskAgentShadowMove(input, { ...deps, liveMoves: new Set(['decision-card']) });
    expect(noEvidence.liveMove).toMatchObject({ kind: 'decision-card', executed: false, ok: false });
    expect(raised).toHaveLength(0);
    events.length = 0;
    const shadow = await recordTaskAgentShadowMove(input, { ...deps, liveMoves: new Set() });
    expect(shadow.move).toBe('decision-card');
    expect(shadow.liveMove).toBeUndefined();
    expect(events.find((entry) => entry.event === 'shadow-move')?.data).toMatchObject({ live: false, liveExecuted: false });
    expect(raised).toHaveLength(0);
  });
});

describe('TA-REVIEW-PASS — 카드 없는 runId 의 단일 카드 멱등 결속', () => {
  const reviewResult = (pr: number) =>
    [job({ taskId: 'unknown-task', feature: `review feature ${pr}`, ok: true, worktreePath: `/tmp/wt-${pr}`, prNumber: pr })];

  test('TA-REVIEW-PASS: 카드 없는 runId 의 리뷰 판단 2회는 카드 1건을 멱등 생성·재사용하고 card.runId 가 입력 ID 와 정확히 일치한다', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-review-create-')), 'task-agent-actions.json');
    const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
    const deps = { statePath: path, env: {}, log: (_c: string, event: string, data: Record<string, unknown>) => { logs.push({ event, data }); }, prFiles: async () => ['src/x.ts'] };
    const input = { runId: 'run-shadow-review', stopReason: 'needs-human' as const, results: reviewResult(26901) };
    const ledger = async () => JSON.parse(await Bun.file(path).text()) as { tasks: Record<string, TaskCard> };
    const first = await recordTaskAgentShadowMove(input, deps);
    expect(first.move).toBe('review');
    const state1 = await ledger();
    const ids = Object.keys(state1.tasks);
    expect(ids).toHaveLength(1);
    const cardId = ids[0]!;
    expect(cardId.startsWith('ta-')).toBe(true);
    expect(state1.tasks[cardId]!.runId).toBe('run-shadow-review');
    expect(state1.tasks[cardId]!.status).toBe('launched');
    expect(state1.tasks[cardId]!.text).toBe('review feature 26901');
    expect(logs.filter((entry) => entry.event === 'card-create-for-run-deferred')).toHaveLength(0);
    // 두 번째 동일 판정 — 카드가 늘지 않고(재사용) runId 결속이 그대로다.
    const second = await recordTaskAgentShadowMove(input, deps);
    expect(second.move).toBe('review');
    const state2 = await ledger();
    expect(Object.keys(state2.tasks)).toEqual([cardId]);
    expect(state2.tasks[cardId]!.runId).toBe('run-shadow-review');
    expect(state2.tasks[cardId]!.history.filter((item) => item.event === 'card-created-for-run')).toHaveLength(1);
  });

  test('복수 카드가 runId 를 나눠 갖으면 임의 생성하지 않고 사유를 남겨 보류한다(fail-closed)', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-review-ambiguous-')), 'task-agent-actions.json');
    const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
    const deps = { statePath: path, env: {}, log: (_c: string, event: string, data: Record<string, unknown>) => { logs.push({ event, data }); }, prFiles: async () => ['src/x.ts'] };
    writeTaskCards(path, [
      { id: 'ta-amb-1', text: 'a', createdAt: '2026-10-23T00:00:00.000Z', status: 'launched', runId: 'run-ambiguous', history: [] },
      { id: 'ta-amb-2', text: 'b', createdAt: '2026-10-23T00:00:00.000Z', status: 'launched', runId: 'run-ambiguous', history: [] },
    ]);
    const out = await recordTaskAgentShadowMove({ runId: 'run-ambiguous', stopReason: 'needs-human', results: reviewResult(26902) }, deps);
    expect(out.move).toBe('review');
    const state = JSON.parse(await Bun.file(path).text()) as { tasks: Record<string, TaskCard> };
    expect(Object.keys(state.tasks).sort()).toEqual(['ta-amb-1', 'ta-amb-2']);
    // runCardFor 가 모호함을 missed 로 남기고, 원시 함수도 복수 카드를 임의 생성 없이 사유와 함께 보류한다 — fail-closed.
    const missed = logs.find((entry) => entry.event === 'run-card-fallback-missed');
    expect(JSON.stringify(missed?.data)).toContain('2 cards share this runId (ambiguous)');
    const deferred = logs.find((entry) => entry.event === 'card-create-for-run-deferred');
    expect(JSON.stringify(deferred?.data)).toContain('ambiguous');
  });

  test('원격 Pod 자식 런·불명 runId 는 원시 함수에서도 임의 생성하지 않고 보류한다', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'shadow-review-primitive-')), 'task-agent-actions.json');
    const pod = idempotentCreateCardForRun(path, { runId: 'run-prim', text: 't', env: { ELANOUS_POD_NAME: 'pod-a' } });
    expect(pod).toEqual({ ok: false, reason: expect.stringContaining('pod-a') });
    const blank = idempotentCreateCardForRun(path, { runId: ' ', text: 't', env: {} });
    expect(blank.ok).toBe(false);
    // 재진입에 안정적 id — 한 번 만들고 같은 runId 로 다시 부르면 같은 카드를 재사용한다.
    const a = idempotentCreateCardForRun(path, { runId: ' run-prim ', text: 't', env: {} });
    expect(a.ok && a.created).toBe(true);
    const b = idempotentCreateCardForRun(path, { runId: 'run-prim', text: 't', env: {} });
    expect(b.ok && b.card.id === (a.ok ? a.card.id : '') && !b.created).toBe(true);
    expect(b.ok && b.card.runId).toBe('run-prim');
    const state = JSON.parse(readFileSync(path, 'utf8')) as { tasks: Record<string, TaskCard> };
    expect(Object.keys(state.tasks)).toHaveLength(1);
    expect(state.tasks[a.ok ? a.card.id : '']!.runId).toBe('run-prim');
  });
});
