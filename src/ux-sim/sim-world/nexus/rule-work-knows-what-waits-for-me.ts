// Partial evidence: a rule-started work failure must not persist its private error text.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { join } from 'node:path';
import { decideGraphApproval } from '../../../graph-runner/runner.js';
import { runAcpServer } from '../../../acp/server.js';
import { runScheduledTurn } from '../../../acp/scheduled-turn.js';
import type { AcpConnectionHandler } from '../../../acp/transport/types.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { createEventRulesApi } from '../../../nexus/api/event-rules.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RULE-WORK-KNOWS-WHAT-WAITS-FOR-ME',
  title: 'A failed rule work does not persist its private error',
  async run(ctx) {
    const before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource(), stateRoot = process.env.ELANOUS_STATE_DIR;
    setElanousConfigDir(ctx.universeRoot); process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    const secret = 'PRIVATE-WORK-FAILURE-CANARY';
    const seen: string[] = [], turns: string[][] = []; let connect!: AcpConnectionHandler;
    const shutdown = new AbortController();
    const server = runAcpServer({ shutdownSignal: shutdown.signal, transportFactory: async (on) => { connect = on; return { kind: 'in-process', address: 'scene', close: async () => {} }; },
      runTurn: async (turn) => { turns.push((turn.promptBlocks ?? []).map((block) => (block as { text?: string }).text ?? '')); await turn.push('Read.'); } });
    const runner = new ExecRequestRunner({ store: new ExecRequestStore(ctx.universeRoot), root: ctx.universeRoot, graphs: async () => [], plan: async () => [] });
    const talk = (text: string, id: string, data?: string) => runScheduledTurn(connect, { jobId: `chat-rule-${id}`, sessionId: null, text, data, quiet: true, maxMs: 60_000 });
    const ledgerDir = join(ctx.universeRoot, 'decisions'); mkdirSync(ledgerDir, { recursive: true });
    const entries = [{ id: 'd1', title: 'Publish advertising copy', dueAt: '2027-01-01T09:00:00.000Z' }, { id: 'd2', title: 'Organize photos', dueAt: null }];
    writeFileSync(join(ledgerDir, 'decisions.jsonl'), entries.map((entry) => JSON.stringify({ type: 'raised', entry: { ...entry, category: 'other', status: 'open', raisedBy: { agent: 'scene' }, refs: [], history: [], scqa: { s: secret, c: secret }, options: [], recommendation: { skipped: true, reason: secret } } })).join('\n') + '\n');
    const api = createEventRulesApi({ dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot,
      workOf: (id) => runner.get(id),
      hands: { notify() {}, keep() {}, async work(sentence, data) { if (sentence === 'Summarize orders') throw new Error(secret); seen.push(data ?? ''); return runner.submit(sentence, undefined, undefined, talk, data).id; }, asks() {}, answered() {} } });
    try {
      const mine = async (body?: unknown): Promise<any> => (await api.owner(new Request('http://local/v1/event-rules', body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json();
      const made = await mine({ do: 'add', rule: { name: 'Orders', trigger: 'server', action: 'work', sentence: 'Summarize orders' } });
      await mine({ do: 'try', id: made.rule.id }); await mine({ do: 'on', id: made.rule.id });
      const response = await api.eventIn(new Request(`http://local/v1/event-rules/in/${made.key}`, { method: 'POST', body: '{"id":"one"}' }), true);
      assert.equal(response.status, 202, 'the event enters the shipped route');
      const state = async (want: string): Promise<any> => {
        const until = Date.now() + 20_000; // not-policy: scene deadline
        while (Date.now() < until) { const record = (await mine()).records[0]; if (record?.state === want) return record; await Bun.sleep(20); } // wait-reason: the real rule pump runs asynchronously
        throw new Error(`expected ${want}, saw ${JSON.stringify((await mine()).records[0])}`);
      };
      const asking = await state('asking');
      decideGraphApproval('event-rule-run', asking.run, 'approved', 'scene', ctx.universeRoot);
      const failed = await state('failed');
      assert.equal(failed.state, 'failed', 'failure must not become success');
      const walk = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((e) => e.isDirectory() ? walk(join(dir, e.name)) : readFileSync(join(dir, e.name), 'utf8')).join('\n');
      assert.ok(!walk(join(ctx.universeRoot, 'graph-runs')).includes(secret), 'graph run must not persist private failure text');
      const other = await mine({ do: 'add', rule: { name: 'Waiting', trigger: 'server', action: 'work', sentence: 'Summarize pending decisions' } });
      await mine({ do: 'try', id: other.rule.id }); await mine({ do: 'on', id: other.rule.id });
      assert.equal((await api.eventIn(new Request(`http://local/v1/event-rules/in/${other.key}`, { method: 'POST', body: '{"id":"two"}' }), true)).status, 202);
      const waiting = await state('asking');
      decideGraphApproval('event-rule-run', waiting.run, 'approved', 'scene', ctx.universeRoot);
      await state('done');
      assert.equal(seen.length, 1, 'the yes starts the work');
      assert.ok(seen[0]!.includes('Publish advertising copy'), `expected title, got ${seen[0]}`);
      assert.ok(seen[0]!.includes('Organize photos'), `expected second title, got ${seen[0]}`);
      assert.ok(seen[0]!.includes('2027-01-01T09:00:00.000Z'), `expected deadline, got ${seen[0]}`);
      assert.ok(!seen[0]!.includes(secret), 'decision contents do not reach the work');
      assert.ok(seen[0]!.includes('/headquarters/#decision-d1') && seen[0]!.includes('/headquarters/#decision-d2'), 'each named decision has its question address');
      assert.ok(turns[0]?.some((block) => block.includes('Publish advertising copy')), 'metadata reaches the real conversation');
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { api.stop(); shutdown.abort(); await server.catch(() => undefined); if (stateRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = stateRoot; if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir(); }
  },
}];
