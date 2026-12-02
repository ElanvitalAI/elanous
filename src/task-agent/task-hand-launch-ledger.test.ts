import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { handTask, PRELAUNCH_CONTRACT_EVENT } from './task-hand.js';
import type { GraphRunState } from '../graph-runner/runner.js';
import { loadRunLedger, runLedgerDir } from '../self-implement/run-ledger.js';
import { queryLaunchUtterances, withHandLaunchPairContext } from '../harness/launch-utterance-ledger.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { setUserConfigOverlay } from '../user-config.js';

const dirs: string[] = [];
afterEach(() => { setUserConfigOverlay(null); resetElanousConfigDir(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

// The injected launcher is the real handTask dispatch seam, before a Pod is submitted.
test('hand parent append failure does not prevent launch and passes a fresh ID and exact text to say child', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-utterance-'));
  dirs.push(root);
  setElanousConfigDir(root);
  const state = join(root, 'task-agent-actions.json');
  const text = '  한 줄 발사 원문  ';
  mkdirSync(join(root, 'launch-utterances'));
  mkdirSync(join(root, 'launch-utterances', `${new Date().toISOString().slice(0, 10)}.jsonl`));
  let launched = false;
  const result = await handTask({ text, live: true, statePath: state,
    prelaunchInspector: () => ({ reason: 'completion-not-code-pr' }),
    launcher: async (argv, _cwd, context) => {
      launched = true;
      if (!context) throw new Error('launch context missing');
      expect(argv.at(-1)).toBe(text.trim()); // say argv keeps the trimmed card text; the exact original rides the pair env
      expect(context.env.ELANOUS_RUN_ID).toBe(context.runId);
      expect(context.launchId).toMatch(/^tl-[0-9a-f]{12}$/);
      rmSync(join(root, 'launch-utterances', `${new Date().toISOString().slice(0, 10)}.jsonl`), { recursive: true });
      // Same seam defaultTaskLauncher applies before it spawns the say child.
      const launchedContext = withHandLaunchPairContext(argv, context);
      const child = spawn('bun', ['bin/elanous.mjs', '--test', '--config-dir', root, ...argv], {
        cwd: process.cwd(), env: { ...process.env, ELANOUS_STATE_DIR: root, ...launchedContext.env }, stdio: 'ignore',
      });
      try {
        for (let attempt = 0; attempt < 160 && queryLaunchUtterances({ root }).length === 0; attempt++) {
          if (child.exitCode !== null) break;
          await Bun.sleep(250);
        }
        expect(queryLaunchUtterances({ root })).toHaveLength(1);
      } finally { child.kill('SIGKILL'); }
      return { runId: context.runId };
    },
  });
  expect(launched).toBe(true);
  const launchId = result.card.launchId;
  if (!launchId) throw new Error('hand launch ID missing');
  expect(launchId).toMatch(/^tl-[0-9a-f]{12}$/);
  expect(readFileSync(state, 'utf8')).toContain(text.trim());
  expect(queryLaunchUtterances({ root }).map((row) => ({ source: row.source, utterance: row.utterance, launchId: row.launchId })))
    .toEqual([{ source: 'say', utterance: text, launchId }]);
}, 120_000);

test('live hand records its own start row with the same ID and utterance passed to its launcher', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-utterance-'));
  dirs.push(root);
  setElanousConfigDir(root);
  const text = 'hand parent original';
  const result = await handTask({ text, live: true, statePath: join(root, 'task-agent-actions.json'),
    prelaunchInspector: () => ({ reason: 'completion-not-code-pr' }),
    launcher: async (argv, _cwd, context) => {
      if (!context) throw new Error('launch context missing');
      expect(argv.at(-1)).toBe(text);
      expect(queryLaunchUtterances({ root }).map((row) => ({ source: row.source, utterance: row.utterance, launchId: row.launchId })))
        .toEqual([{ source: 'hand', utterance: text, launchId: context.launchId }]);
      return { runId: context.runId };
    },
  });
  expect(result.launched).toBe(true);
}, 120_000);

test('live hand records pre-launch engine and imageDigest in run-ledger before launcher runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-contract-'));
  dirs.push(root);
  setElanousConfigDir(root);
  setUserConfigOverlay((config) => ({ ...config, tools: { ...config.tools, selfImplement: { ...config.tools.selfImplement, engine: 'graph' } } }));
  const source = `commit:${'a'.repeat(40)}`;
  const imageDigest = `sha256:${'b'.repeat(64)}`;
  const ledger = runLedgerDir(root);
  let observedPrelaunch: Record<string, unknown> | undefined;
  const result = await handTask({
    text: '대상 경로: src/task-agent/task-hand.ts\n계약 기록 시험',
    live: true,
    source,
    imageDigest,
    tier: '하',
    statePath: join(root, 'task-agent-actions.json'),
    prelaunchInspector: () => ({ reason: 'completion-not-code-pr' }),
    launcher: async (argv, _cwd, context) => {
      if (!context) throw new Error('launch context missing');
      expect(argv).toContain('--source');
      expect(argv).toContain(source);
      expect(argv).toContain('--image-digest');
      expect(argv).toContain(imageDigest);
      const entries = loadRunLedger(context.runId, ledger) ?? [];
      observedPrelaunch = entries.find((entry) => entry.event === PRELAUNCH_CONTRACT_EVENT)?.data;
      return { runId: context.runId };
    },
  });
  expect(result.launched).toBe(true);
  expect(result.card.imageDigest).toBe(imageDigest);
  expect(observedPrelaunch).toMatchObject({
    cardId: result.card.id,
    engine: 'graph-run:graph',
    imageDigest,
    source,
    tier: '하',
    launcher: 'graph-run',
    completion: 'code-pr',
  });
});

test('non-code-pr graph-run records pre-launch engine and explicit null imageDigest when omitted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-contract-graph-'));
  dirs.push(root);
  setElanousConfigDir(root);
  const source = `commit:${'c'.repeat(40)}`;
  const ledger = runLedgerDir(root);
  let observedPrelaunch: Record<string, unknown> | undefined;
  const result = await handTask({
    text: '대상 경로: docs/conductor/SELF-IMPLEMENT-DECOMPOSE.md\n조사 카드',
    completion: 'research-report',
    source,
    tier: '중',
    live: true,
    statePath: join(root, 'task-agent-actions.json'),
    graphRunner: async (_path, options): Promise<GraphRunState> => {
      const runId = options.runId!;
      const entries = loadRunLedger(runId, ledger) ?? [];
      observedPrelaunch = entries.find((entry) => entry.event === PRELAUNCH_CONTRACT_EVENT)?.data;
      return {
        graphId: 'work-research-report',
        runId,
        status: 'done',
        path: [],
        nodes: [],
        executed: 0,
        dryRun: false,
        statePath: join(root, 'run.json'),
      };
    },
  });
  expect(result.launched).toBe(true);
  expect(observedPrelaunch).toMatchObject({
    cardId: result.card.id,
    engine: 'graph-run',
    imageDigest: null,
    source,
    tier: '중',
    launcher: 'graph-run',
    completion: 'research-report',
  });
});

test('omitted optional contract fields normalize to non-empty defaults and ledger failure aborts before both launch boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-contract-fail-'));
  dirs.push(root);
  setElanousConfigDir(root);
  const ledger = runLedgerDir(root);

  // Omitted source/tier on a live hand resolve to explicit non-empty tokens instead of null.
  let omittedRow: Record<string, unknown> | undefined;
  await handTask({
    text: '대상 경로: src/task-agent/task-hand.ts\n기본값 계약 시험',
    live: true,
    statePath: join(root, 'state-ok.json'),
    prelaunchInspector: () => ({ reason: 'completion-not-code-pr' }),
    launcher: async (_argv, _cwd, context) => {
      const entries = loadRunLedger(context!.runId, ledger) ?? [];
      omittedRow = entries.find((entry) => entry.event === PRELAUNCH_CONTRACT_EVENT)?.data;
      return { runId: context!.runId };
    },
  });
  expect(omittedRow).toMatchObject({
    source: 'unpinned',
    tier: 'unknown',
    launcher: 'graph-run',
    imageDigest: null,
  });

  // Unwritable ledgerDir fails closed before invoking either launcher or graphRunner.
  const brokenLedger = join(root, 'not-a-dir');
  writeFileSync(brokenLedger, 'blocking-file');
  let launcherCalls = 0;
  let graphRunnerCalls = 0;
  await expect(handTask({
    text: '대상 경로: src/task-agent/task-hand.ts\n원장 실패 코드 경로',
    live: true,
    statePath: join(root, 'state-fail-code.json'),
    ledgerDir: brokenLedger,
    prelaunchInspector: () => ({ reason: 'completion-not-code-pr' }),
    launcher: async (_argv, _cwd, context) => {
      launcherCalls += 1;
      return { runId: context!.runId };
    },
  })).rejects.toThrow('prelaunch ledger write failed');
  expect(launcherCalls).toBe(0);

  await expect(handTask({
    text: '대상 경로: docs/conductor/SELF-IMPLEMENT-DECOMPOSE.md\n원장 실패 그래프 경로',
    completion: 'research-report',
    live: true,
    statePath: join(root, 'state-fail-graph.json'),
    ledgerDir: brokenLedger,
    graphRunner: async (_path, options): Promise<GraphRunState> => {
      graphRunnerCalls += 1;
      return {
        graphId: 'work-research-report',
        runId: options.runId!,
        status: 'done',
        path: [],
        nodes: [],
        executed: 0,
        dryRun: false,
        statePath: join(root, 'run.json'),
      };
    },
  })).rejects.toThrow('prelaunch ledger write failed');
  expect(graphRunnerCalls).toBe(0);
});
