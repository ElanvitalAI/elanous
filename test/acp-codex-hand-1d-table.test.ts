// HAND-ADAPTER-CODEX — the 판정식 run, row by row: the recorded app-server fixture is replayed through the Codex hand adapter and
// every frame's ACTUAL 1d row (frame · app-server method → 1d event kind ⊕ the fields the contract names) is printed next to the
// 1d table row it must match. The closed event set is read from 내부 문서 `HAND-CONTRACT` §1d (not from the adapter), and
// the repository's JSON-RPC client inventory is pinned — a new client anywhere in src/ fails this file («새 JSON-RPC 클라이언트 0»).
// Every observation is one `CODEX-1D {json}` line (the raw output). Expectations are literals.
//
// run: bun test test/acp-codex-hand-1d-table.test.ts
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { HAND_1D_EVENT_KINDS, replayCodexFixtureFile, type CodexRecordedEvent } from '../src/acp/codex-hand-event-adapter.js';

const ROOT = join(import.meta.dir, '..');
const FIXTURE = join(import.meta.dir, 'fixtures', 'codex-app-server-1d.jsonl');
const out = (event: string, data: Record<string, unknown>): void => console.log(`CODEX-1D ${JSON.stringify({ event, ...data })}`);

/** The 1d table for the recorded fixture: frame → method → the 1d rows it must produce (kind ⊕ contract fields). [] = filtered. */
const TABLE_1D: ReadonlyArray<{ frame: number; method: string; rows: ReadonlyArray<{ kind: string; fields?: Record<string, unknown> }> }> = [
  { frame: 0, method: 'thread/started', rows: [{ kind: 'session.updated' }] },
  { frame: 1, method: 'thread/status/changed', rows: [{ kind: 'session.updated' }] },
  { frame: 2, method: 'turn/started', rows: [{ kind: 'turn.started' }] },
  { frame: 3, method: 'item/agentMessage/delta', rows: [{ kind: 'message.delta' }] },
  { frame: 4, method: 'item/started', rows: [] }, // an agentMessage item start is not a tool
  { frame: 5, method: 'item/started', rows: [{ kind: 'tool.updated' }] },
  { frame: 6, method: 'item/commandExecution/outputDelta', rows: [{ kind: 'command.output' }] },
  { frame: 7, method: 'item/commandExecution/requestApproval', rows: [{ kind: 'request.opened', fields: { id: 101 } }] },
  { frame: 8, method: 'item/commandExecution/requestApproval', rows: [{ kind: 'request.resolved', fields: { id: 101 } }] },
  { frame: 9, method: 'item/completed', rows: [{ kind: 'tool.updated' }] },
  { frame: 10, method: 'item/fileChange/outputDelta', rows: [{ kind: 'tool.updated' }] },
  { frame: 11, method: 'item/fileChange/requestApproval', rows: [{ kind: 'request.opened' }] },
  { frame: 12, method: 'item/fileChange/requestApproval', rows: [{ kind: 'request.resolved' }] },
  { frame: 13, method: 'item/permissions/requestApproval', rows: [{ kind: 'request.opened' }] },
  { frame: 14, method: 'item/permissions/requestApproval', rows: [{ kind: 'request.resolved' }] },
  { frame: 15, method: 'item/tool/requestUserInput', rows: [{ kind: 'request.opened' }] },
  { frame: 16, method: 'item/tool/requestUserInput', rows: [{ kind: 'request.resolved' }] },
  { frame: 17, method: 'turn/plan/updated', rows: [{ kind: 'plan.updated' }] },
  { frame: 18, method: 'item/plan/delta', rows: [{ kind: 'plan.updated' }] },
  { frame: 19, method: 'thread/tokenUsage/updated', rows: [{ kind: 'usage.updated' }] },
  { frame: 20, method: 'account/rateLimits/updated', rows: [{ kind: 'usage.updated' }] },
  { frame: 21, method: 'turn/completed', rows: [{ kind: 'turn.terminal', fields: { status: 'completed', disposition: 'reusable' } }] },
];

/** HAND-CONTRACT §1d «사건(닫힌 집합): `a` · `b` / `c` …» — the vocabulary as the contract writes it. */
function contractEventSet(): string[] {
  const doc = readFileSync(join(ROOT, 'docs', 'conductor', 'HAND-CONTRACT.md'), 'utf8');
  const section = doc.slice(doc.indexOf('### 1d.'));
  const line = section.split('\n').find((l) => l.includes('사건(닫힌 집합)'));
  if (!line) throw new Error('HAND-CONTRACT §1d: «사건(닫힌 집합)» line not found');
  return [...line.matchAll(/`([a-z]+\.[a-z_]+)`/gu)].map((m) => m[1]!);
}

/** Every non-test src/ file that writes JSON-RPC 2.0 frames or builds an SDK JSON-RPC connection. */
function jsonRpcClientInventory(): string[] {
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { if (name !== 'node_modules') walk(p); continue; }
      if (!p.endsWith('.ts') || p.endsWith('.test.ts')) continue;
      const text = readFileSync(p, 'utf8');
      if (/jsonrpc['"]?\s*:\s*['"]2\.0['"]/u.test(text) || /new (?:ClientSideConnection|AgentSideConnection)\b|createMessageConnection\(/u.test(text)) hits.push(relative(ROOT, p));
    }
  };
  walk(join(ROOT, 'src'));
  return hits.sort();
}

describe('HAND-ADAPTER-CODEX · app-server fixture → 1d table', () => {
  out('run', { command: 'bun test test/acp-codex-hand-1d-table.test.ts', fixture: relative(ROOT, FIXTURE) });

  test('the adapter vocabulary is exactly the HAND-CONTRACT §1d closed set', () => {
    const doc = contractEventSet();
    out('contract-set', { doc, adapter: [...HAND_1D_EVENT_KINDS] });
    expect(new Set(doc)).toEqual(new Set<string>(HAND_1D_EVENT_KINDS));
    expect(doc.length).toBe(10);
  });

  test('every fixture frame produces exactly its 1d table row (printed: expected vs actual)', () => {
    const result = replayCodexFixtureFile(FIXTURE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byFrame = new Map<number, CodexRecordedEvent[]>();
    for (const e of result.events) byFrame.set(e.frame ?? -1, [...(byFrame.get(e.frame ?? -1) ?? []), e]);
    let mismatches = 0;
    for (const row of TABLE_1D) {
      const actual = (byFrame.get(row.frame) ?? []).map((e) => ({ kind: e.kind, method: e.method, payload: e.payload }));
      const match = actual.length === row.rows.length && row.rows.every((want, i) => actual[i]!.kind === want.kind && actual[i]!.method === row.method &&
        Object.entries(want.fields ?? {}).every(([k, v]) => (actual[i]!.payload as Record<string, unknown> | null)?.[k] === v));
      if (!match) mismatches++;
      out('row', { frame: row.frame, method: row.method, expected: row.rows, actual: actual.map((a) => ({ kind: a.kind, payload: a.payload })), match });
    }
    const unexpected = result.events.filter((e) => !TABLE_1D.some((r) => r.frame === e.frame));
    out('summary', { frames: result.framesProcessed, events: result.events.length, tableRows: TABLE_1D.length, mismatches, unexpected: unexpected.length });
    expect(result.framesProcessed).toBe(22);
    expect(result.events.length).toBe(21);
    expect(mismatches).toBe(0);
    expect(unexpected).toEqual([]);
  });

  test('new JSON-RPC client 0 — the repository inventory is the pinned one (the adapter is not in it)', () => {
    const inv = jsonRpcClientInventory();
    out('jsonrpc-inventory', { files: inv, count: inv.length });
    expect(inv).toEqual([
      'src/a2a/server.ts',
      'src/acp/client.ts',
      'src/acp/codex-app-server-client.ts',
      'src/acp/codex-app-server-proto.ts',
      'src/acp/server.ts',
      'src/cli/mcp-call.ts',
      'src/cli/mcp-login.ts',
      'src/els/mcp-serve.ts',
      'src/mcp/client.ts',
      'src/mcp/protocol.ts',
      'src/mcp/server.ts',
      'src/nexus/api/mcp-http.ts',
      'src/skills/tools/lsp/client.ts',
      'src/skills/tools/lsp/types.ts',
      'src/tui-client/dashboard-session.ts',
      'src/ux-sim/classic-tui-seat-scenarios.ts',
      'src/ux-sim/sim-world/graph/trigger-mcp.ts',
    ]);
    expect(inv.filter((f) => f.startsWith('src/acp/'))).toEqual([
      'src/acp/client.ts',
      'src/acp/codex-app-server-client.ts',
      'src/acp/codex-app-server-proto.ts',
      'src/acp/server.ts',
    ]);
    expect(inv.includes('src/acp/codex-hand-event-adapter.ts')).toBe(false);
  });

  test('failure paths: an unreadable fixture and an empty fixture are visible in the result', () => {
    const missing = replayCodexFixtureFile(join(import.meta.dir, 'fixtures', 'no-such-codex-fixture.jsonl'));
    const failing = replayCodexFixtureFile(FIXTURE, () => { throw new Error('EIO: injected read failure'); });
    const empty = replayCodexFixtureFile(FIXTURE, () => '\n\n');
    out('failure', { missing, failing, empty });
    expect(missing.ok).toBe(false);
    expect(failing).toEqual({ ok: false, error: 'fixture read failed: EIO: injected read failure', events: [] });
    expect(empty).toEqual({ ok: true, empty: true, framesProcessed: 0, events: [] });
  });
});
