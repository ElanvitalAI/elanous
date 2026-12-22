import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { Command } from 'commander';
import { AcpAgent } from '../../../acp/client.js';
import { AGY_ACP_HAND_SPEC } from '../../../acp/acp-hand-runner.js';
import { debug } from '../../../debug/log.js';
import { LogStore, StoreSink } from '../../../mss/logging/log-store.js';
import { llmPackFile, readOne } from '../../../kit/resource-facts/llm-pack-reader.js';
import { readSupervisorLogsFromStore } from '../../../agent-mission/supervisor-metrics.js';
import { registerSupervisorMetricsCommand } from '../../../agent-mission/supervisor-metrics-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// Synthetic wire inputs at AcpAgent.prompt, the shared live hand/relay/brain entry.
const cases = {
  ok: { prompt: 'MARK:perm', ok: true, tools: 1, stopReason: 'end_turn' },
  quota: { prompt: 'MARK:quota', ok: false, tools: 0, stopReason: null },
  crash: { prompt: 'MARK:die-once', ok: false, tools: 0, stopReason: null },
} as const;
type Case = keyof typeof cases;

async function prove(ctx: SimWorldScenarioContext, turns: readonly Case[]): Promise<SimWorldScenarioOutcome> {
  mkdirSync(ctx.universeRoot, { recursive: true });
  const path = join(ctx.universeRoot, 'outcomes.db');
  const store = new LogStore(path, { instance: 'acp-outcome-sim' });
  const sink = new StoreSink(store, 'acp', { installExitHandlers: false });
  const detach = debug.registerSink(sink);
  const agent = new AcpAgent({
    backendId: AGY_ACP_HAND_SPEC.id,
    backendSpec: { ...AGY_ACP_HAND_SPEC, command: process.execPath,
      args: [resolve('test/fixtures/fake-acp-llm-server.ts')], protocolVersions: [1] },
    cwd: ctx.universeRoot, env: { FAKE_ACP_LLM_STATE: ctx.universeRoot },
    log: () => {}, permissionApprover: async () => true,
  });
  try {
    await agent.start();
    const session = await agent.newSession();
    const models = agent.getSessionModels(session)!.availableModels;
    const accounts = readOne(llmPackFile('accounts')).raw!;
    const groups = (accounts.agy as { groups: Record<string, { models: string[] }> }).groups;
    // Fixture model selection comes from peer facts + the shipped policy, never a pinned model id.
    const picks = Object.entries(groups).flatMap(([pool, row]) => {
      const model = models.find(m => row.models.some(prefix => m.modelId.startsWith(prefix)));
      return model ? [{ pool, model: model.modelId }] : [];
    });
    assert.ok(picks.length >= 2, 'fixture must cover two policy pools');
    const expected = [];
    const sessions: string[] = [];
    for (const kind of turns) {
      const session = await agent.newSession();
      sessions.push(session);
      const pick = picks[kind === 'crash' ? 1 : 0]!;
      await agent.setSessionModel(session, pick.model);
      let failed = false;
      try { await agent.prompt(session, [{ type: 'text', text: cases[kind].prompt }], () => {}); }
      catch (error) { failed = true; if (cases[kind].ok) throw error; }
      assert.equal(failed, !cases[kind].ok);
      expected.push({ provider: AGY_ACP_HAND_SPEC.id, ...pick, class: kind,
        ok: cases[kind].ok, toolCalls: cases[kind].tools, stopReason: cases[kind].stopReason });
    }
    sink.flush();
    const rows = store.queryAll({ exactCategories: ['llm.acp'] }).filter(row => row.event === 'turn-outcome');
    assert.equal(rows.length, turns.length, 'exactly one operational row per prompt');
    const payloads = rows.map(row => {
      assert.equal(row.level, 'info');
      const d = JSON.parse(row.data!);
      assert.equal(typeof d.durationMs, 'number');
      assert.ok(Number.isFinite(d.durationMs) && d.durationMs >= 0);
      assert.ok(sessions.includes(d.sessionId));
      return d;
    });
    payloads.sort((a, b) => turns.indexOf(a.class) - turns.indexOf(b.class));
    assert.equal(new Set(payloads.map(d => d.turnId)).size, turns.length);
    assert.deepEqual(payloads.map(({ provider, pool, model, class: cls, ok, toolCalls, stopReason }) =>
      ({ provider, pool, model, class: cls, ok, toolCalls, stopReason })), expected);
    const cli = new Command();
    let output = '';
    registerSupervisorMetricsCommand(cli.command('agent-mission'), {
      read: readSupervisorLogsFromStore(path), write: text => { output = text; },
    });
    await cli.parseAsync(['agent-mission', 'metrics', '--json'], { from: 'user' });
    const report = JSON.parse(output);
    assert.equal(report.missions, 0, 'ACP turns must not inflate mission counts');
    assert.deepEqual(report.acpTurns.sort((a: { turns: number }, b: { turns: number }) => b.turns - a.turns).map((g: { turns: number; succeeded: number; successRate: number }) =>
      [g.turns, g.succeeded, g.successRate]), turns.length === 3 ? [[2, 1, 0.5], [1, 0, 0]] : [[1, 0, 0]]);
    await cli.parseAsync(['agent-mission', 'metrics'], { from: 'user' });
    for (const pick of expected) assert.ok(output.includes(`pool ${pick.pool} · model ${pick.model}`));
    ctx.recorder.event('acp.outcomes', { rows: payloads, groups: report.acpTurns });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: String(error), diff: error instanceof Error ? error.stack ?? error.message : String(error) };
  } finally {
    await agent.stop();
    detach();
    sink.close();
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-AGY-OBS-ACP-ROWS-PROOF', title: 'Three ACP turns yield three rows and per-pool success', run: ctx => prove(ctx, ['ok', 'quota', 'crash']) },
  { id: 'AGY-OBS-ACP-ROWS-QUOTA', title: 'L2 quota rejection stays a failed info row', run: ctx => prove(ctx, ['quota']) },
  { id: 'AGY-OBS-ACP-ROWS-CRASH', title: 'L2 peer exit yields one failed row without a prompt reply', run: ctx => prove(ctx, ['crash']) },
];
