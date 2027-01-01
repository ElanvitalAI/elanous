// Partial evidence: a rule-started work failure must not persist its private error text.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
  id: 'RULE-WORK-KNOWS-WHAT-WAITS-FOR-ME-REST-OPEN',
  title: 'Approved rule work receives an explicit empty-list instruction',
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
    const openApi = () => createEventRulesApi({ dir: join(ctx.universeRoot, 'rules'), root: ctx.universeRoot,
      workOf: (id) => runner.get(id),
      hands: { notify() {}, keep() {}, async work(sentence, data) { if (sentence === 'Summarize orders') throw new Error(secret); seen.push(data ?? ''); return runner.submit(sentence, undefined, undefined, talk, data).id; }, asks() {}, answered() {} } });
    let api = openApi();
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
      writeFileSync(join(ledgerDir, 'decisions.jsonl'), '');
      const emptyEvent = () => new Request(`http://local/v1/event-rules/in/${other.key}`, { method: 'POST', headers: { 'x-event-id': 'empty-once' }, body: '{"id":"three"}' });
      api.stop();
      const release = join(ctx.universeRoot, 'release-replay');
      const ready = [join(ctx.universeRoot, 'replay-ready-1'), join(ctx.universeRoot, 'replay-ready-2')];
      const workers = ready.map((file) => Bun.spawn([process.execPath, join(import.meta.dir, 'rule-work-waits-replay-worker.ts'), ctx.universeRoot, join(ctx.universeRoot, 'rules'), other.key, file, release], { stdout: 'pipe', stderr: 'pipe' }));
      try {
        const deadline = performance.now() + 60_000; // not-policy: independent worker startup deadline
        while (!ready.every(existsSync) && workers.every((worker) => worker.exitCode === null) && performance.now() < deadline) await Bun.sleep(10);
        assert.ok(ready.every(existsSync), 'both senders reached the door');
        writeFileSync(release, 'go');
        const results = await Promise.all(workers.map(async (worker) => { const output = await new Response(worker.stdout).text(); const error = await new Response(worker.stderr).text(); assert.equal(await worker.exited, 0, error); return JSON.parse(output) as { status: number; body: { result: string } }; }));
        assert.deepEqual(results.map((result) => result.status).sort(), [200, 202], 'only one concurrent sender is accepted');
        assert.deepEqual(results.map((result) => result.body.result).sort(), ['again', 'taken']);
      } finally { for (const worker of workers) if (worker.exitCode === null) worker.kill(); }
      api = openApi();
      await api.wake();
      const repeated = await api.eventIn(emptyEvent(), true);
      assert.equal(repeated.status, 200, 'a repeated event is not accepted twice');
      assert.equal((await repeated.json() as { result: string }).result, 'again');
      const emptyAsk = await state('asking');
      assert.equal(seen.length, 1, 'no reading happens before the owner says yes');
      api.stop();
      api = openApi();
      const afterCut = await state('asking');
      assert.equal(afterCut.id, emptyAsk.id, 'the waiting record survives a restart');
      assert.equal(afterCut.run, emptyAsk.run, 'the same question waits after restart');
      const repeatedAfterCut = await api.eventIn(emptyEvent(), true);
      assert.equal(repeatedAfterCut.status, 200, 'replay after restart does not make another event');
      assert.equal((await repeatedAfterCut.json() as { result: string }).result, 'again');
      decideGraphApproval('event-rule-run', emptyAsk.run, 'approved', 'scene', ctx.universeRoot);
      await api.wake();
      await state('done');
      assert.equal(seen.length, 2, 'the approved empty reading reaches the work');
      assert.ok(seen[1]!.includes('if empty, answer exactly “없어요”'), 'the empty answer is specified explicitly');
      assert.ok(seen[1]!.includes('{"decisions":[]}'), 'the empty list is supplied as data');
      assert.equal((await mine()).records.filter((record: { id: string }) => record.id === emptyAsk.id).length, 1, 'the accepted event keeps one record');
      writeFileSync(join(ledgerDir, 'decisions.jsonl'), 'broken');
      assert.equal((await api.eventIn(new Request(`http://local/v1/event-rules/in/${other.key}`, { method: 'POST', body: '{"id":"broken"}' }), true)).status, 202);
      const brokenAsk = await state('asking');
      decideGraphApproval('event-rule-run', brokenAsk.run, 'approved', 'scene', ctx.universeRoot);
      await api.wake();
      const broken = await state('failed');
      assert.equal(broken.state, 'failed', 'a broken ledger cannot be reported as empty or done');
      assert.equal(seen.length, 2, 'a failed ledger read never reaches work as an empty list');
      assert.equal(readFileSync(join(ledgerDir, 'decisions.jsonl'), 'utf8'), 'broken', 'the reader does not repair or write the ledger');
      return { ok: true } as const;
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { api.stop(); shutdown.abort(); await server.catch(() => undefined); if (stateRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = stateRoot; if (before) setElanousConfigDir(before, source ?? undefined); else resetElanousConfigDir(); }
  },
}];
