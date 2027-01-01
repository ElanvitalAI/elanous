// SILENT-TURN-CLOCKS — silent ACP turns and MCP tool calls are bounded only by the policy turn limit
// (graphs/policies/llm/mix.yaml hq_relay.turn_timeout_sec) or the caller's streamTotalTimeoutMs, and a new
// hardcoded turn clock or unguarded fetch in src/llm/acp-llm or src/llm/brain-relay fails the guard test.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import ts from 'typescript';
import type { LLMMessage, LLMStreamEvent } from '../../llm.js';
import { liveRelayPolicy } from '../brain-relay/policy.js';
import { ACP_LLM_BACKENDS } from './backends.js';
import { AcpLlmError } from './errors.js';
import { AcpLlmPool, defaultPoolPolicy, type PoolAgent } from './pool.js';
import { makeAcpLlmProvider } from './provider.js';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const PACK_MIX = join(REPO_ROOT, 'graphs', 'policies', 'llm', 'mix.yaml');
const PACK_CATALOG = join(REPO_ROOT, 'graphs', 'policies', 'llm', 'catalog.yaml');

const tempDirs: string[] = [];
const pools: AcpLlmPool[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.dispose()));
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const user = (content: string): LLMMessage => ({ role: 'user', content });

async function textOf(gen: AsyncGenerator<LLMStreamEvent>): Promise<string> {
  let out = '';
  for await (const e of gen) if (e.type === 'text') out += (e as { delta: string }).delta;
  return out;
}

function makeSilentFakeAgent(delayMs: number, reply: string): { agent: PoolAgent; getCancelled: () => boolean } {
  let alive = true;
  let cancelled = false;
  let wakePrompt: (() => void) | null = null;
  let resolveExit!: (r: { code: number | null; signal: NodeJS.Signals | null }) => void;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => { resolveExit = r; });
  const agent = {
    get alive() { return alive; },
    get pid() { return null; },
    async start() { return { protocolVersion: 1, agentCapabilities: {} }; },
    async newSession() { return { sessionId: 'sess-silent' }; },
    async selectSessionModel() {},
    async setSessionConfigOption() {},
    async getSessionModels() { return null; },
    async resumeSession() { return { sessionId: 'sess-silent' }; },
    async loadSession() { return { sessionId: 'sess-silent' }; },
    async forkSession() { return { sessionId: 'sess-silent' }; },
    async extRequest() { return {}; },
    async closeSession() {},
    getCapabilities() { return null; },
    whenExited() { return exited; },
    async cancel() {
      cancelled = true;
      wakePrompt?.();
    },
    async stop() {
      if (!alive) return;
      alive = false;
      resolveExit({ code: 0, signal: null });
    },
    async prompt(_sessionId: string, _prompt: unknown, onUpdate?: (update: never) => void) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, delayMs);
        wakePrompt = () => { clearTimeout(t); resolve(); };
      });
      if (!cancelled) onUpdate?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } as never);
      return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
    },
  } as unknown as PoolAgent;
  return { agent, getCancelled: () => cancelled };
}

function setupPoolWithAgent(answerMs: number, makeAgent: () => PoolAgent) {
  const base = ACP_LLM_BACKENDS.agy;
  const profile = { ...base, mcp: { ...base.mcp, transports: [] } };
  const pool = new AcpLlmPool(profile, {
    createAgent: makeAgent,
    policy: { ...defaultPoolPolicy(), answerMs, startProbeMs: 1_000, sessionOpenMs: 1_000, stopGraceMs: 50 },
    readRssMb: async () => 100,
  });
  pools.push(pool);
  return makeAcpLlmProvider('agy', { pool, installed: () => true });
}

// --- Static clock guard across src/llm/acp-llm and src/llm/brain-relay ---

const TURN_LIMIT_LITERAL_RE = /\b(?:answerMs|streamTotalTimeoutMs|turnTimeoutSec|turnTimeoutMs|turn_timeout_sec)\s*[:=]\s*\d[\d_]*/g;

// Named allowlist for non-turn-clock literals and short status checks that already exist.
const ALLOWED_TURN_LITERAL_LINES: ReadonlyArray<{ file: string; snippet: string }> = [
  { file: 'src/llm/brain-relay/policy.ts', snippet: 'export const RELAY_OFF' },
  { file: 'src/llm/brain-relay/policy.ts', snippet: 'turnTimeoutSec: 900' },
];

// The time argument of every setTimeout / AbortSignal.timeout in these folders, by its exact text. Each one is a policy value, a
// caller's bound or a short status probe; a new clock has to be added here by name, so it is seen in review.
const ALLOWED_CLOCKS: Readonly<Record<string, readonly string[]>> = {
  'src/llm/acp-llm/mcp-bridge.ts': ['Math.max(0, ms)'],
  'src/llm/acp-llm/pool.ts': ['ms', 'this.policy.idleMs', 'this.policy.stopGraceMs'],
  'src/llm/acp-llm/provider.ts': ['Math.max(1, timeoutMs)', 'turn.pool.policy.stopGraceMs', 'turn.pool.policy.toolResultWaitMs'],
  // Admission waits for either a queue seat or a returning tool result, according to policy.
  'src/llm/brain-relay/admission.ts': ['waitSec * 1000'],
  // Doctor's separate process/page probe has startup headroom beyond its answer policy.
  'src/llm/brain-relay/ask-doctor.ts': ['p.answerMs + 10_000'],
  'src/llm/brain-relay/cli.ts': ['8000'],
  'src/llm/brain-relay/client.ts': ['ms', '5000', '(deps.turnTimeoutMs ?? relayTurnTimeoutMs)()'],
  'src/llm/brain-relay/mission-shipping.ts': ['policy.shipMs'],
  'src/llm/brain-relay/serve.ts': ['overlapMaxMs', 'takeConfirmMs', 'residentPolicy().takeConfirm'],
  // Seat lending is distinct from the parked-tool and turn limits.
  'src/llm/brain-relay/server.ts': ['deps.policy().toolResultWaitSec * 1000', 'deps.policy().turnTimeoutSec * 1000', 'deps.policy().toolSeatKeepSec * 1000'],
};

const calleeName = (call: ts.CallExpression): string => {
  const c = call.expression;
  return ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
};
const isAbortTimeout = (call: ts.CallExpression): boolean => ts.isPropertyAccessExpression(call.expression)
  && call.expression.name.text === 'timeout' && ts.isIdentifier(call.expression.expression) && call.expression.expression.text === 'AbortSignal';

/** The fetch's own options object says `timeout: false`, or bounds itself with AbortSignal.timeout (whose value is checked on its own). */
function fetchIsBounded(call: ts.CallExpression): boolean {
  let options: ts.Expression | undefined = call.arguments[1];
  while (options && (ts.isAsExpression(options) || ts.isSatisfiesExpression(options) || ts.isParenthesizedExpression(options))) options = options.expression;
  return !!options && ts.isObjectLiteralExpression(options) && options.properties.some((p) => {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) return false;
    if (p.name.text === 'timeout') return p.initializer.kind === ts.SyntaxKind.FalseKeyword;
    return p.name.text === 'signal' && ts.isCallExpression(p.initializer) && isAbortTimeout(p.initializer);
  });
}

// Reads the syntax tree, so comments and neighbouring calls never count. It does not catch every form: an aliased timer
// (`const later = setTimeout`) or a constant passed through an allowed parameter name such as `ms` still gets by.
export function findSilentTurnClockViolations(file: string, source: string): string[] {
  const violations: string[] = [];
  source.split('\n').forEach((line, i) => {
    const matches = line.match(TURN_LIMIT_LITERAL_RE);
    if (matches && !ALLOWED_TURN_LITERAL_LINES.some((a) => a.file === file && line.includes(a.snippet))) {
      violations.push(`${file}:${i + 1}: hardcoded turn limit (${matches.join(', ')})`);
    }
  });
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const at = `${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`;
      const abort = isAbortTimeout(node);
      if (abort || calleeName(node) === 'setTimeout') {
        const time = node.arguments[abort ? 0 : 1]?.getText(tree) ?? '(none)';
        if (!ALLOWED_CLOCKS[file]?.includes(time)) violations.push(`${at}: clock not on the allowlist (${time})`);
      } else if (calleeName(node) === 'fetch' && !fetchIsBounded(node)) {
        violations.push(`${at}: fetch() without its own timeout: false or AbortSignal.timeout`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return violations;
}

function collectNonTestTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectNonTestTsFiles(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

describe('SILENT-TURN-CLOCKS', () => {
  test('C1: defaultPoolPolicy.answerMs reads graphs/policies/llm/mix.yaml hq_relay.turn_timeout_sec', () => {
    const policyMs = liveRelayPolicy().policy.turnTimeoutSec * 1000;
    expect(defaultPoolPolicy().answerMs).toBe(policyMs);

    const dir = mkdtempSync(join(tmpdir(), 'silent-clocks-pack-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, 'catalog.yaml'), readFileSync(PACK_CATALOG, 'utf8'));
    writeFileSync(join(dir, 'mix.yaml'), readFileSync(PACK_MIX, 'utf8').replace('turn_timeout_sec: 900', 'turn_timeout_sec: 12'));

    const prev = process.env.LLM_POLICY_PACK_DIR;
    process.env.LLM_POLICY_PACK_DIR = dir;
    try {
      expect(defaultPoolPolicy().answerMs).toBe(12_000);
    } finally {
      if (prev === undefined) delete process.env.LLM_POLICY_PACK_DIR;
      else process.env.LLM_POLICY_PACK_DIR = prev;
    }
  });

  test('U1: a silent fake ACP agent answers inside policy.answerMs and times out past policy.answerMs', async () => {
    const okProvider = setupPoolWithAgent(5_000, () => makeSilentFakeAgent(50, 'silent-ok').agent);
    const reply = await textOf(okProvider.streamChat!([user('hi')], {}));
    expect(reply).toBe('silent-ok');

    const slow = makeSilentFakeAgent(5_000, 'too-late');
    const timeoutProvider = setupPoolWithAgent(40, () => slow.agent);
    let err: unknown;
    try {
      await textOf(timeoutProvider.streamChat!([user('hi')], {}));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AcpLlmError);
    expect((err as AcpLlmError).kind).toBe('timeout');
    expect(slow.getCancelled()).toBe(true);
  });

  test('E1: caller streamTotalTimeoutMs overrides policy.answerMs in both directions', async () => {
    const longerProvider = setupPoolWithAgent(30, () => makeSilentFakeAgent(70, 'caller-won').agent);
    const reply = await textOf(longerProvider.streamChat!([user('hi')], { streamTotalTimeoutMs: 5_000 }));
    expect(reply).toBe('caller-won');

    const shorter = makeSilentFakeAgent(5_000, 'too-late');
    const shorterProvider = setupPoolWithAgent(5_000, () => shorter.agent);
    let err: unknown;
    try {
      await textOf(shorterProvider.streamChat!([user('hi')], { streamTotalTimeoutMs: 30 }));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AcpLlmError);
    expect((err as AcpLlmError).kind).toBe('timeout');
    expect(shorter.getCancelled()).toBe(true);
  });

  test('C1: mcp-stdio-relay forwards a silent tool call and exits cleanly when stdin closes', async () => {
    const token = 'test-mcp-token';
    const srv = createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end();
        return;
      }
      if (req.url?.endsWith('/closed')) return; // held: the conversation goes on
      let body = '';
      req.on('data', (c) => { body += c.toString('utf8'); });
      req.on('end', () => {
        const parsed = JSON.parse(body) as { id: number };
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { ok: true } }));
        }, 50);
      });
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address() as { port: number };
    const relayPath = join(REPO_ROOT, 'src', 'llm', 'acp-llm', 'mcp-stdio-relay.ts');

    const child = spawn('bun', [relayPath, `http://127.0.0.1:${addr.port}/mcp`], {
      env: { ...process.env, ELANOUS_ACP_LLM_MCP_TOKEN: token },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    const gotLine = new Promise<string>((resolve) => {
      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
        if (stdout.includes('\n')) resolve(stdout.trim());
      });
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' })}\n`);

    const line = await gotLine;
    expect(JSON.parse(line)).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    child.stdin.end();

    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(code).toBe(0);
  });

  test('clock guard: no hardcoded turn limits or unguarded fetch() in src/llm/acp-llm or src/llm/brain-relay', () => {
    const dirs = [
      join(REPO_ROOT, 'src', 'llm', 'acp-llm'),
      join(REPO_ROOT, 'src', 'llm', 'brain-relay'),
    ];
    const violations = dirs.flatMap(collectNonTestTsFiles).flatMap((full) => {
      const rel = relative(REPO_ROOT, full).replace(/\\/g, '/');
      return findSilentTurnClockViolations(rel, readFileSync(full, 'utf8'));
    });
    expect(violations).toEqual([]);
  });

  test('clock guard: relay policy clocks do not allow a different expression or file', () => {
    const cases = [
      ['src/llm/brain-relay/admission.ts', 'waitSec * 1000'],
      ['src/llm/brain-relay/ask-doctor.ts', 'p.answerMs + 10_000'],
      ['src/llm/brain-relay/client.ts', '(deps.turnTimeoutMs ?? relayTurnTimeoutMs)()'],
      ['src/llm/brain-relay/server.ts', 'deps.policy().toolSeatKeepSec * 1000'],
    ] as const;
    for (const [file, expression] of cases) {
      expect(findSilentTurnClockViolations(file, `setTimeout(cancel, ${expression});`)).toEqual([]);
      expect(findSilentTurnClockViolations(file, `setTimeout(cancel, (${expression}) + 1);`)).toEqual([
        `${file}:1: clock not on the allowlist ((${expression}) + 1)`,
      ]);
      expect(findSilentTurnClockViolations('src/llm/acp-llm/mcp-bridge.ts', `setTimeout(cancel, ${expression});`)).toEqual([
        `src/llm/acp-llm/mcp-bridge.ts:1: clock not on the allowlist (${expression})`,
      ]);
    }
  });

  test('clock guard: fails on example strings with the old constant or an unguarded fetch', () => {
    const oldConstantExample = `export function defaultPoolPolicy() {\n  return { answerMs: 300_000, };\n}`;
    expect(findSilentTurnClockViolations('src/llm/acp-llm/pool.ts', oldConstantExample).length).toBe(1);

    const unguardedFetchExample = `const res = await fetch(url, {\n  method: 'POST',\n  body: line,\n});`;
    expect(findSilentTurnClockViolations('src/llm/acp-llm/mcp-stdio-relay.ts', unguardedFetchExample).length).toBe(1);
  });

  test('clock guard: a named constant, a neighbour\'s timeout and a comment do not hide a clock', () => {
    const relay = 'src/llm/acp-llm/mcp-stdio-relay.ts';
    const named = 'const TURN_MS = 300_000;\nsetTimeout(cancel, TURN_MS);\nconst s = AbortSignal.timeout(TURN_MS);';
    expect(findSilentTurnClockViolations('src/llm/acp-llm/pool.ts', named).length).toBe(2);
    const neighbour = `await fetch(url, { method: 'POST' });\nawait fetch(other, { timeout: false });`;
    expect(findSilentTurnClockViolations(relay, neighbour)).toEqual([expect.stringContaining(`${relay}:1:`)]);
    const comment = `await fetch(url, { method: 'POST' /* timeout: false */ }); // timeout: false`;
    expect(findSilentTurnClockViolations(relay, comment).length).toBe(1);
    expect(findSilentTurnClockViolations(relay, 'await fetch(url, { timeout: false });')).toEqual([]);
  });
});
