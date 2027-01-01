// REAL-ROAD-REVIEW-ROUTE-ENGINE-ARGS — exercises the shipped `bin/elanous.mjs review <PR>` -> `self review <PR>`
// routing end-to-end with stand-in command-line engines (`gh`, `agy`, `claude-agent-acp`, `claude`) on PATH,
// verifying received engine/backend/model arguments against each policy reviewer and confirming that answers from
// another engine or without a reported model are refused without writing a route verdict (#51900, #58512).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type EngineEvent = {
  readonly bin: string;
  readonly args: readonly string[];
  readonly event?: string;
  readonly modelId?: string;
  readonly currentModelId?: string;
};

type AgyMode =
  | { readonly kind: 'match' }
  | { readonly kind: 'first-other-then-match'; readonly otherModel: string }
  | { readonly kind: 'first-unreported-then-match' }
  | { readonly kind: 'all-other'; readonly otherModel: string };

function readJsonl(file: string): EngineEvent[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EngineEvent);
}

function spawnAsync(
  command: string,
  args: readonly string[],
  opts: { readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
): Promise<{ readonly status: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, [...args], { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        resolvePromise({ status: null, stdout, stderr: `${stderr}\n[timeout after ${opts.timeoutMs}ms]` });
      }
    }, opts.timeoutMs);
    child.stdout?.on('data', (chunk: Buffer | string) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer | string) => { stderr += chunk.toString(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolvePromise({ status: code, stdout, stderr });
      }
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolvePromise({ status: null, stdout, stderr: `${stderr}\n${err.message}` });
      }
    });
  });
}

async function runRoutedReviewCase(opts: {
  readonly root: string;
  readonly name: string;
  readonly pr: string;
  readonly agyMode: AgyMode;
  readonly blockAgy?: boolean;
  readonly enableClaude?: boolean;
}): Promise<{
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly events: EngineEvent[];
  readonly routeFiles: readonly string[];
  readonly routeRecords: Record<string, Record<string, unknown>>;
}> {
  const caseRoot = join(opts.root, opts.name);
  const repo = join(caseRoot, 'repo');
  const state = join(caseRoot, 'state');
  const bin = join(caseRoot, 'bin');
  const logFile = join(caseRoot, 'engines.jsonl');
  const counterFile = join(caseRoot, 'acp-count.txt');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(state, 'status'), { recursive: true });
  mkdirSync(join(state, '.gemini', 'antigravity-cli'), { recursive: true });
  mkdirSync(join(state, '.local', 'bin'), { recursive: true });
  mkdirSync(join(state, '.claude'), { recursive: true });
  mkdirSync(join(state, 'review-mix'), { recursive: true });
  mkdirSync(bin, { recursive: true });

  const git = (...args: string[]) =>
    spawnSync(
      'git',
      ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' },
    );
  git('init', '-qb', 'main');
  writeFileSync(join(repo, 'a.txt'), 'hello\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'pr');
  writeFileSync(join(repo, 'a.txt'), 'hello world\n');
  git('add', '.');
  git('commit', '-qm', 'pr change');
  git('remote', 'add', 'origin', 'https://github.com/test/repo.git');
  writeFileSync(join(state, '.gitconfig'), `[url "${repo}"]\n\tinsteadOf = https://github.com/test/repo.git\n`);
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const base = git('rev-parse', 'main').stdout.trim();
  const diff = git('diff', 'main..HEAD').stdout;

  // Stand-in `gh` CLI
  writeFileSync(
    join(caseRoot, 'gh-impl.mjs'),
    `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: 'gh', args }) + '\\n');
if (args[0] === 'pr' && args[1] === 'view') {
  if (args.includes('.headRefOid')) { console.log(${JSON.stringify(head)}); process.exit(0); }
  console.log(JSON.stringify({
    number: ${Number(opts.pr)},
    title: 'test pr',
    body: 'test body',
    state: 'OPEN',
    headRefOid: ${JSON.stringify(head)},
    headRefName: 'pr',
    baseRefName: 'main',
    baseRefOid: ${JSON.stringify(base)},
    url: 'https://github.com/test/repo/pull/${opts.pr}',
    isCrossRepository: false,
    headRepositoryOwner: { login: 'test' },
    headRepository: { name: 'repo' },
    files: [{ path: 'a.txt', additions: 1, deletions: 1 }],
  }));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'diff') { console.log(${JSON.stringify(diff)}); process.exit(0); }
if (args[0] === 'api') {
  if (args[1]?.includes('/pulls/${opts.pr}/commits')) {
    console.log(JSON.stringify([{ sha: ${JSON.stringify(head)}, commit: { message: 'pr change', author: { name: 'sim', email: 'sim@example.invalid' } } }]));
    process.exit(0);
  }
  if (args[1]?.includes('/pulls/${opts.pr}/files')) {
    console.log(JSON.stringify([{ filename: 'a.txt', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\\n-hello\\n+hello world' }]));
    process.exit(0);
  }
  if (args[1]?.includes('/pulls/${opts.pr}')) {
    console.log(JSON.stringify({
      number: ${Number(opts.pr)},
      title: 'test pr',
      body: 'test body',
      state: 'open',
      html_url: 'https://github.com/test/repo/pull/${opts.pr}',
      head: { sha: ${JSON.stringify(head)}, ref: 'pr', repo: { name: 'repo', full_name: 'test/repo', owner: { login: 'test' }, fork: false } },
      base: { sha: ${JSON.stringify(base)}, ref: 'main', repo: { name: 'repo', full_name: 'test/repo', owner: { login: 'test' } } },
    }));
    process.exit(0);
  }
}
console.log('{}');
`,
  );
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(caseRoot, 'gh-impl.mjs'))} "$@"\n`,
    { mode: 0o755 },
  );

  // Stand-in ACP command-line engine (`agy` / `claude-agent-acp`)
  const acpImplPath = join(caseRoot, 'acp-impl.mjs');
  writeFileSync(
    acpImplPath,
    `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
const isWrapper = process.argv[2] === 'agy' || process.argv[2] === 'claude-agent-acp';
const name = isWrapper ? process.argv[2] : basename(process.argv[1] || 'claude-agent-acp');
const args = isWrapper ? process.argv.slice(3) : process.argv.slice(2);
const log = (ev) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ bin: name, args, ...ev }) + '\\n');
log({ event: 'spawn' });
const mode = ${JSON.stringify(opts.agyMode)};
const counterFile = ${JSON.stringify(counterFile)};
const isAcpTurn = args[0] === 'acp' || name === 'claude-agent-acp';
let turnIndex = 0;
if (isAcpTurn) {
  turnIndex = existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8').trim() || '0') + 1 : 1;
  writeFileSync(counterFile, String(turnIndex));
}
let currentModelId = 'default';
const availableModels = ${JSON.stringify([
  catalogRouteModelId('agy-claude-acp'),
  catalogRouteModelId('gemini-neon-acp'),
  catalogRouteModelId('gemini-acp'),
  'opus',
].map((modelId) => ({ modelId, name: modelId })))};
const isMismatchTurn = (mode.kind === 'first-other-then-match' && turnIndex === 1) || mode.kind === 'all-other';
const isUnreportedTurn = mode.kind === 'first-unreported-then-match' && turnIndex === 1;
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const send = (res) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: res }) + '\\n');
  if (msg.method === 'initialize') {
    send({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false } } });
  } else if (msg.method === 'session/new') {
    if (isUnreportedTurn) {
      send({ sessionId: 'sess-1' });
    } else if (isMismatchTurn) {
      const other = mode.otherModel;
      currentModelId = other;
      send({ sessionId: 'sess-1', models: { currentModelId: other, availableModels: [{ modelId: other, name: other }] } });
    } else {
      send({ sessionId: 'sess-1', models: { currentModelId, availableModels } });
    }
  } else if (msg.method === 'session/set_model') {
    log({ event: 'set_model', modelId: msg.params?.modelId });
    if (!isMismatchTurn && !isUnreportedTurn) {
      currentModelId = msg.params?.modelId ?? currentModelId;
    }
    send({ modelId: currentModelId });
  } else if (msg.method === 'session/prompt') {
    log({ event: 'prompt', currentModelId: isUnreportedTurn ? undefined : currentModelId });
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'VERDICT: PASS\\nMUST-FIX: none\\nSHOULD-FIX: none\\n' } } },
    }) + '\\n');
    send({ stopReason: 'end_turn' });
  }
});
`,
  );

  if (!opts.blockAgy) {
    writeFileSync(
      join(bin, 'agy'),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(acpImplPath)} agy "$@"\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(state, '.local', 'bin', 'agy'),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(acpImplPath)} agy "$@"\n`,
      { mode: 0o755 },
    );
  }
  writeFileSync(
    join(bin, 'claude-agent-acp'),
    `#!${process.execPath}\nimport ${JSON.stringify(acpImplPath)};\n`,
    { mode: 0o755 },
  );

  const now = Date.now();
  if (opts.enableClaude) {
    writeFileSync(join(state, '.claude', '.credentials.json'), '{}');
    writeFileSync(
      join(bin, 'claude'),
      `#!/bin/sh\nif [ "$1" = "auth" ]; then echo '{"loggedIn":true,"email":"sim@example.invalid","orgId":"org-1"}'; exit 0; fi\nexit 1\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(state, 'review-mix', 'claude-fuel.json'),
      JSON.stringify({
        default: {
          account: 'default',
          identity: { email: 'sim@example.invalid', orgId: 'org-1' },
          at: now,
          overage: false,
          status: 'allowed',
          windows: {
            seven_day: { used: 0.1, resetsAt: now + 86_400_000, status: 'allowed' },
            five_hour: { used: 0.1, resetsAt: now + 18_000_000, status: 'allowed' },
          },
        },
      }),
    );
  }

  writeFileSync(
    join(state, 'status', 'llm-usage.json'),
    JSON.stringify({
      ts: now,
      accounts: [
        ...(opts.blockAgy
          ? [{ provider: 'agy', account: 'default', usedPercent: 100, status: 'exhausted' }]
          : [
              { provider: 'agy', account: 'default', usedPercent: 10, status: 'ok' },
              { provider: 'agy', account: 'Claude and GPT models', usedPercent: 10, status: 'ok' },
              { provider: 'agy', account: 'Gemini Models', usedPercent: 10, status: 'ok' },
            ]),
        ...(opts.enableClaude
          ? [{ provider: 'claude', account: 'default', usedPercent: 10, status: 'ok' }]
          : [{ provider: 'claude', account: 'default', usedPercent: 100, status: 'exhausted' }]),
        { provider: 'codex', account: 'default', usedPercent: 100, status: 'exhausted' },
        { provider: 'codex', account: 'team', usedPercent: 100, status: 'exhausted' },
        { provider: 'codex', account: 'third', usedPercent: 100, status: 'exhausted' },
        { provider: 'grok', account: 'default', usedPercent: 100, status: 'exhausted' },
      ],
    }),
  );

  const cli = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
  const env = { ...process.env };
  delete env.ELANOUS_TRACK;
  delete env.ELANOUS_ELN_BIN_DIR;
  delete env.ELANOUS_MISSION_CONTEXT;
  delete env.ELANOUS_TEST_FAKE_LLM;
  delete env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER;
  const r = await spawnAsync(process.execPath, [cli, 'review', opts.pr], {
    cwd: repo,
    timeoutMs: 60_000,
    env: {
      ...env,
      PATH: `${bin}:${join(state, '.local', 'bin')}:${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
      HOME: state,
      XDG_CONFIG_HOME: state,
      ELANOUS_HOME: caseRoot,
      ELANOUS_STATE_DIR: state,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_CONFIG_DIR: state,
      ELANOUS_REVIEW_PLACED: '1',
    },
  });

  const rr = join(state, 'review-results');
  const files = existsSync(rr) ? readdirSync(rr).filter((f) => f.startsWith('route-')) : [];
  const routeRecords: Record<string, Record<string, unknown>> = {};
  for (const f of files) {
    routeRecords[f] = JSON.parse(readFileSync(join(rr, f), 'utf8')) as Record<string, unknown>;
  }
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    events: readJsonl(logFile),
    routeFiles: files,
    routeRecords,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REAL-ROAD-REVIEW-ROUTE-ENGINE-ARGS',
    title: 'A routed review asks the engine that the policy names, and an answer of another engine is not kept',
    async run(ctx) {
      const scratch = isInsideOpsRoot(ctx.universeRoot) ? (isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir()) : ctx.universeRoot;
      const root = mkdtempSync(join(scratch, 'real-road-route-'));
      try {
        const policy = loadReviewMixPolicy().reviewers;
        const agyClaudeModel = DEFAULT_ROUTE_POLICY.routes[policy['agy-claude'].engine]!.model;
        const geminiModel = DEFAULT_ROUTE_POLICY.routes[policy['gemini-acp'].engine]!.model;
        const claudeAcpModel = DEFAULT_ROUTE_POLICY.routes[policy['claude-acp'].engine]!.model;
        const terraModel = DEFAULT_ROUTE_POLICY.routes['terra-third']!.model;
        const grokModel = DEFAULT_ROUTE_POLICY.routes.grok!.model;

        // C1 policy matrix check: verify every reviewer row in review-reviewers.yaml resolves to its exact engine/backend/model flags
        const expectedFlags: Record<string, readonly string[]> = {
          'agy-claude-acp': ['--acp', '--acp-backend', 'agy', '--acp-model', agyClaudeModel],
          'gemini-neon-acp': ['--acp', '--acp-backend', 'agy', '--acp-model', geminiModel],
          'claude-acp': ['--acp', '--acp-backend', 'claude', '--acp-model', claudeAcpModel],
          'terra-third': ['--model', terraModel],
          grok: ['--model', grokModel],
        };
        for (const [routeId, want] of Object.entries(expectedFlags)) {
          const got = selfReviewArgsFor(DEFAULT_ROUTE_POLICY.routes[routeId]!, policy);
          if (JSON.stringify(got) !== JSON.stringify(want)) {
            return simWorldFailure(
              JSON.stringify({ routeId, got, want }),
              `C1: policy reviewer ${routeId} must resolve to its policy engine, backend and model arguments`,
            );
          }
        }

        // Run all five real-road CLI scenarios concurrently in isolated roots
        const [c1AgyClaude, c1ClaudeAcp, c2Mismatch, c2Unreported, e1AllFail] = await Promise.all([
          runRoutedReviewCase({ root, name: 'c1-agy-claude', pr: '101', agyMode: { kind: 'match' } }),
          runRoutedReviewCase({ root, name: 'c1-claude-acp', pr: '102', agyMode: { kind: 'match' }, blockAgy: true, enableClaude: true }),
          runRoutedReviewCase({ root, name: 'c2-mismatch', pr: '103', agyMode: { kind: 'first-other-then-match', otherModel: terraModel } }),
          runRoutedReviewCase({ root, name: 'c2-unreported', pr: '105', agyMode: { kind: 'first-unreported-then-match' } }),
          runRoutedReviewCase({ root, name: 'e1-all-fail', pr: '107', agyMode: { kind: 'all-other', otherModel: terraModel } }),
        ]);

        // C1a: agy-claude routed through `bin/elanous.mjs review` -> `self review` -> stand-in `agy acp`
        ctx.recorder.event('real-road.c1-agy-claude', {
          status: c1AgyClaude.status,
          routeFiles: c1AgyClaude.routeFiles,
          stderr: c1AgyClaude.stderr,
          acpEvents: c1AgyClaude.events.filter((e) => e.bin !== 'gh'),
        });
        const setModelAgyClaude = c1AgyClaude.events.find((e) => e.bin === 'agy' && e.event === 'set_model');
        const agyClaudeRecord = Object.values(c1AgyClaude.routeRecords)[0];
        if (
          setModelAgyClaude?.modelId !== agyClaudeModel ||
          c1AgyClaude.routeFiles.length !== 1 ||
          !c1AgyClaude.routeFiles[0]?.startsWith('route-agy-claude-acp-101-') ||
          agyClaudeRecord?.respondedModel !== agyClaudeModel ||
          agyClaudeRecord?.invalid !== false
        ) {
          return simWorldFailure(
            JSON.stringify({ setModelAgyClaude, routeFiles: c1AgyClaude.routeFiles, agyClaudeRecord, stderr: c1AgyClaude.stderr }),
            'C1: agy-claude must ask agy ACP with its policy model and record a valid verdict',
          );
        }

        // C1b: claude-acp routed through `bin/elanous.mjs review` -> `self review` with `claude/opus`
        ctx.recorder.event('real-road.c1-claude-acp', {
          status: c1ClaudeAcp.status,
          routeFiles: c1ClaudeAcp.routeFiles,
          stderr: c1ClaudeAcp.stderr,
        });
        if (!c1ClaudeAcp.stderr.includes(`→ claude-acp (claude/${claudeAcpModel}) via policy`)) {
          return simWorldFailure(
            JSON.stringify({ stderr: c1ClaudeAcp.stderr }),
            'C1: claude-acp must route to claude/opus via policy',
          );
        }

        // C2a & U1: first engine answers as another engine (terraModel) -> refused, not stored, advances to gemini-neon-acp
        ctx.recorder.event('real-road.c2-mismatch', {
          status: c2Mismatch.status,
          routeFiles: c2Mismatch.routeFiles,
          stderr: c2Mismatch.stderr,
          acpEvents: c2Mismatch.events.filter((e) => e.bin !== 'gh'),
        });
        const mismatchPrompts = c2Mismatch.events.filter((e) => e.bin === 'agy' && e.event === 'prompt').map((e) => e.currentModelId);
        const mismatchSetModel = c2Mismatch.events.find((e) => e.bin === 'agy' && e.event === 'set_model');
        const geminiRecord = Object.values(c2Mismatch.routeRecords)[0];
        if (
          mismatchPrompts.length !== 2 ||
          mismatchPrompts[0] !== terraModel ||
          mismatchPrompts[1] !== geminiModel ||
          mismatchSetModel?.modelId !== geminiModel ||
          !c2Mismatch.stderr.includes('verdict refused — responded-model-mismatch') ||
          c2Mismatch.routeFiles.some((f) => f.startsWith('route-agy-claude-acp-')) ||
          c2Mismatch.routeFiles.length !== 1 ||
          !c2Mismatch.routeFiles[0]?.startsWith('route-gemini-neon-acp-103-') ||
          geminiRecord?.respondedModel !== geminiModel ||
          geminiRecord?.invalid !== false
        ) {
          return simWorldFailure(
            JSON.stringify({ mismatchPrompts, mismatchSetModel, routeFiles: c2Mismatch.routeFiles, geminiRecord, stderr: c2Mismatch.stderr }),
            'C2/U1: mismatched responder must be refused without storing and advance to the next route',
          );
        }

        // C2b: first engine omits its model -> refused as responded-model-unknown, not stored, advances to gemini-neon-acp
        ctx.recorder.event('real-road.c2-unreported', {
          status: c2Unreported.status,
          routeFiles: c2Unreported.routeFiles,
          stderr: c2Unreported.stderr,
        });
        const unreportedRecord = Object.values(c2Unreported.routeRecords)[0];
        if (
          !c2Unreported.stderr.includes('verdict refused — responded-model-unknown') ||
          c2Unreported.routeFiles.some((f) => f.startsWith('route-agy-claude-acp-')) ||
          c2Unreported.routeFiles.length !== 1 ||
          !c2Unreported.routeFiles[0]?.startsWith('route-gemini-neon-acp-105-') ||
          unreportedRecord?.respondedModel !== geminiModel ||
          unreportedRecord?.invalid !== false
        ) {
          return simWorldFailure(
            JSON.stringify({ routeFiles: c2Unreported.routeFiles, unreportedRecord, stderr: c2Unreported.stderr }),
            'C2: unreported responder model must be refused without storing and advance to the next route',
          );
        }

        // E1: all routes answer as another engine -> non-zero exit, no route verdict stored, stderr explains why
        ctx.recorder.event('real-road.e1-all-fail', {
          status: e1AllFail.status,
          routeFiles: e1AllFail.routeFiles,
          stderr: e1AllFail.stderr,
        });
        if (
          e1AllFail.status !== 3 ||
          e1AllFail.routeFiles.length !== 0 ||
          !e1AllFail.stderr.includes('verdict refused — responded-model-mismatch') ||
          !e1AllFail.stderr.includes('waiver path')
        ) {
          return simWorldFailure(
            JSON.stringify({ status: e1AllFail.status, routeFiles: e1AllFail.routeFiles, stderr: e1AllFail.stderr }),
            'E1: when all routes fail, the PR stays without a verdict and explains why',
          );
        }

        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
