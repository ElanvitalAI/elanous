import { describe, expect, it, spyOn } from 'bun:test';
import { Command } from 'commander';
import { debug } from '../debug/log.js';
import { streamLLM, streamLLMWithTools, type LLMProvider } from '../llm.js';
import { LogStore, type LogStoreRow } from '../mss/logging/log-store.js';
import { registerUsageCommand } from '../cli/usage-cli.js';
import { excludeCoveredPodRawRows, rollupRunUsage, type RunUsageInput } from './run-usage-rollup.js';

describe('returned Pod raw usage coverage', () => {
  it('drops raw rows only for Jobs with a measured rollup, independent of input order', () => {
    const covered = { origin: 'pod', podJob: 'job-a', site: 'agent-turn', inputTokens: 10 };
    const uncovered = { origin: 'pod', podJob: 'job-b', site: 'agent-turn', inputTokens: 20 };
    const missing = { job: 'job-b', site: 'pod-rollup:missing', measured: false };
    const rollup = { job: 'job-a', site: 'pod-rollup:agent-turn', inputTokens: 10 };
    const local = { site: 'agent-turn', inputTokens: 3 };
    expect(excludeCoveredPodRawRows([covered, uncovered, missing, rollup, local])).toEqual([uncovered, missing, rollup, local]);
    expect(excludeCoveredPodRawRows([rollup, covered])).toEqual([rollup]);
  });
});

const usageInputs: RunUsageInput[] = [
  { runId: 'A', site: 'stream-llm', role: 'classify', model: 'm', billingProvider: 'p', billing: 'api', hostId: 'h1', inputTokens: 10, outputTokens: 2, cost: { kind: 'known', usd: 1 } },
  { runId: 'A', site: 'agent-turn', role: 'implement', model: 'm', billingProvider: 'p', billing: 'api', hostId: 'h1', inputTokens: 3, cost: { kind: 'included', apiEquivalentUsd: 0.5 } },
  { runId: 'A', site: 'agent-turn', role: 'implement', model: 'm', billingProvider: 'p', billing: 'api', hostId: 'h2', inputTokens: 4, cost: { kind: 'partial', usd: 0.25 } },
  { runId: 'B', site: 'stream-llm', role: 'classify', model: 'm', billingProvider: 'p', billing: 'api', hostId: 'h3', outputTokens: 5, cost: { kind: 'actual', usd: 2 } },
  { runId: 'B', site: 'agent-turn', model: 'm', billingProvider: 'p', billing: 'api', hostId: 'h3' },
];

function logRow(data: RunUsageInput, id: number): LogStoreRow {
  return { id, ts: '2026-09-27T00:00:00Z', ts_ms: Date.parse('2026-09-27T00:00:00Z'),
    level: 'info', instance: 'test', surface: 'tui', category: 'llm.usage', event: 'llm-usage',
    session_id: null, trace_id: null, data: JSON.stringify(data) };
}

async function usageRuns(args: string[], readRunLogs: (query: { sinceMs?: number }) => LogStoreRow[]) {
  const lines: string[] = [];
  const command = new Command();
  registerUsageCommand(command, { readRunLogs, out: { log: (line) => lines.push(line) },
    exit: (code) => { throw new Error(`exit ${code}`); } });
  await command.parseAsync(['usage', 'runs', ...args], { from: 'user' });
  return lines;
}

describe('rollupRunUsage', () => {
  it('groups by the complete run/model/billing-provider/billing tuple and collects distinct hosts', () => {
    const rows = rollupRunUsage([
      { runId: 'run', model: 'm', billingProvider: 'gateway', billing: 'api', hostId: 'h1', inputTokens: 2, outputTokens: 3, cost: { kind: 'actual', usd: 1 } },
      { runId: 'run', model: 'm', billingProvider: 'gateway', billing: 'api', hostId: 'h2', inputTokens: 5, outputTokens: 7, cost: { kind: 'known', usd: 2 } },
      { runId: 'run', model: 'm', billingProvider: 'gateway', billing: 'api', hostId: 'h1', cacheReadInputTokens: 11, cacheCreationInputTokens: 13, reasoningOutputTokens: 17, cost: { kind: 'partial', usd: 0.5 } },
      { runId: 'other', model: 'm', billingProvider: 'gateway', billing: 'api' },
      { runId: 'run', model: 'other', billingProvider: 'gateway', billing: 'api' },
      { runId: 'run', model: 'm', billingProvider: 'other', billing: 'api' },
      { runId: 'run', model: 'm', billingProvider: 'gateway', billing: 'subscription', cost: { kind: 'included', usd: 0, apiEquivalentUsd: 4 } },
    ]);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({
      runId: 'run', model: 'm', billingProvider: 'gateway', billing: 'api', hostIds: ['h1', 'h2'],
      calls: 3, inputTokens: 7, outputTokens: 10, cacheReadInputTokens: 11,
      cacheCreationInputTokens: 13, reasoningOutputTokens: 17,
      usdKnown: 3.5, unknownCostCalls: 1, includedCalls: 0, apiEquivalentUsd: 0,
    });
    expect(rows[4]).toMatchObject({ calls: 1, includedCalls: 1, unknownCostCalls: 0, usdKnown: 0, apiEquivalentUsd: 4 });
  });

  it('uses (none) for absent runId and keeps missing or unknown costs separate from known zero', () => {
    const rows = rollupRunUsage([
      { model: 'm', billingProvider: 'p', billing: 'api', cost: { kind: 'unknown' } },
      { runId: null, model: 'm', billingProvider: 'p', billing: 'api' },
      { model: 'm', billingProvider: 'p', billing: 'api', cost: { kind: 'known', usd: 0 } },
      { model: 'm', billingProvider: 'p', billing: 'api', cost: { kind: 'actual', usd: Number.NaN } },
      { model: 'm', billingProvider: 'p', billing: 'api', inputTokens: Number.NaN, cost: { kind: 'partial', usd: 1.25 } },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ runId: '(none)', calls: 5, hostIds: [], inputTokens: 0, usdKnown: 1.25, unknownCostCalls: 4 });
    expect(rollupRunUsage([])).toEqual([]);
  });

  it('does not collide when tuple components contain separators', () => {
    const rows = rollupRunUsage([
      { runId: 'a|b', model: 'c', billingProvider: 'p', billing: 'api' },
      { runId: 'a', model: 'b|c', billingProvider: 'p', billing: 'api' },
    ]);
    expect(rows).toHaveLength(2);
  });

  it('keeps the default run row shape while role/site groups merge runs and preserve costs', () => {
    expect(rollupRunUsage(usageInputs)).toEqual([
      { runId: 'A', model: 'm', billingProvider: 'p', billing: 'api', hostIds: ['h1', 'h2'], calls: 3,
        inputTokens: 17, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
        reasoningOutputTokens: 0, usdKnown: 1.25, unknownCostCalls: 1, includedCalls: 1, apiEquivalentUsd: 0.5 },
      { runId: 'B', model: 'm', billingProvider: 'p', billing: 'api', hostIds: ['h3'], calls: 2,
        inputTokens: 0, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
        reasoningOutputTokens: 0, usdKnown: 2, unknownCostCalls: 1, includedCalls: 0, apiEquivalentUsd: 0 },
    ]);
    expect(rollupRunUsage(usageInputs, { by: 'run' })).toEqual(rollupRunUsage(usageInputs));
    expect(rollupRunUsage(usageInputs, { by: 'role' })).toEqual([
      { runId: '(all)', role: 'classify', site: 'stream-llm', model: 'm', billingProvider: 'p', billing: 'api',
        hostIds: ['h1', 'h3'], calls: 2, inputTokens: 10, outputTokens: 7, cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0, reasoningOutputTokens: 0, usdKnown: 3, unknownCostCalls: 0,
        includedCalls: 0, apiEquivalentUsd: 0 },
      { runId: '(all)', role: 'implement', site: 'agent-turn', model: 'm', billingProvider: 'p', billing: 'api',
        hostIds: ['h1', 'h2'], calls: 2, inputTokens: 7, outputTokens: 0, cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0, reasoningOutputTokens: 0, usdKnown: 0.25, unknownCostCalls: 1,
        includedCalls: 1, apiEquivalentUsd: 0.5 },
      { runId: '(all)', role: '(none)', site: 'agent-turn', model: 'm', billingProvider: 'p', billing: 'api',
        hostIds: ['h3'], calls: 1, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0, reasoningOutputTokens: 0, usdKnown: 0, unknownCostCalls: 1,
        includedCalls: 0, apiEquivalentUsd: 0 },
    ]);
  });

  it('keeps role/site/model/billing tuple components separate', () => {
    const rows = rollupRunUsage([
      { role: null, site: null, model: 'm', billingProvider: 'p', billing: 'api' },
      { role: 'a|b', site: 'c', model: 'm', billingProvider: 'p', billing: 'api' },
      { role: 'a', site: 'b|c', model: 'm', billingProvider: 'p', billing: 'api' },
      { role: 'a|b', site: 'c', model: 'other', billingProvider: 'p', billing: 'api' },
      { role: 'a|b', site: 'c', model: 'm', billingProvider: 'other', billing: 'api' },
      { role: 'a|b', site: 'c', model: 'm', billingProvider: 'p', billing: 'subscription' },
    ], { by: 'role' });
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ runId: '(all)', role: '(none)', site: '(none)', calls: 1 });
  });
});

describe('usage runs --by phase', () => {
  it('aggregates the call-specified phase, retaining the original token counts and default run shape', async () => {
    const phases = ['authoring', 'implement', 'review', 'summary', 'landing/re-gate', 'repair-relaunch', 'coordination', 'release-gate', 'other'];
    const inputs = phases.map((phase, index) => ({ runId: 'phase-run', phase, model: 'm', inputTokens: index + 1, outputTokens: 2 }));
    const read = () => [...inputs, { runId: 'phase-run', model: 'm', inputTokens: 9 }].map(logRow);
    const rows = JSON.parse((await usageRuns(['--by', 'phase', '--json'], read))[0]!);
    for (const [index, phase] of phases.entries()) {
      expect(rows.find((entry: { phase: string }) => entry.phase === phase)).toMatchObject({ calls: 1, inputTokens: index + 1, outputTokens: 2 });
    }
    expect(rows.find((entry: { phase: string }) => entry.phase === '(none)')).toMatchObject({ calls: 1, inputTokens: 9 });
    expect((await usageRuns(['--by', 'phase'], read)).some((line) => line.startsWith('phase=review  hosts='))).toBe(true);
    const defaults = JSON.parse((await usageRuns(['--json'], read))[0]!);
    expect(defaults).toEqual(rollupRunUsage(read().map((entry) => JSON.parse(entry.data!))));
    expect(defaults[0]).not.toHaveProperty('phase');
  });

  it('passes a phase-specified LLM stream through the usage ledger and the actual CLI aggregation', async () => {
    const provider: LLMProvider = {
      name: 'meter-test', defaultModel: 'meter-model', available: () => true,
      async *chat() { yield 'ok'; },
      async *streamChat() {
        yield { type: 'usage', usage: { inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 } };
        yield { type: 'text', delta: 'ok' };
      },
    };
    const store = new LogStore(':memory:');
    const observed: Record<string, unknown>[] = [];
    const original = debug.log.bind(debug);
    const spy = spyOn(debug, 'log').mockImplementation((category, event, data, options) => {
      if (category === 'llm.usage' && event === 'llm-usage') {
        observed.push(data as Record<string, unknown>);
        store.insertBatch([{ rec: { ts: '2026-10-20T00:00:00Z', category, event, data: data as Record<string, unknown> }, surface: 'tui' }]);
      } else original(category, event, data, options);
    });
    try {
      // #36422: the test universe defaults to the fake LLM — streamLLM only lets an
      // injected fixture provider own the turn with preferExplicitProvider
      // (streamLLMWithTools already does, cf. llm.ts "owns this turn").
      expect(await streamLLM([{ role: 'user', content: 'measure' }], () => {}, { provider, preferExplicitProvider: true, usagePhase: 'review' })).toBe('ok');
      expect(await streamLLMWithTools([{ role: 'user', content: 'measure' }], { onText() {}, dispatchTool: async () => 'unused' }, { provider, usagePhase: 'implement' })).toBe('ok');
      expect(await streamLLM([{ role: 'user', content: 'measure' }], () => {}, { provider, preferExplicitProvider: true })).toBe('ok');
      expect(observed).toHaveLength(3);
      expect(observed[0]).toMatchObject({ phase: 'review', inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 });
      expect(observed[1]).toMatchObject({ phase: 'implement', inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 });
      expect(observed[2]).not.toHaveProperty('phase');
      const read = (query: Parameters<LogStore['query']>[0]) => store.query(query);
      const rows = JSON.parse((await usageRuns(['--by', 'phase', '--json'], read))[0]!);
      for (const phase of ['review', 'implement', '(none)']) {
        expect(rows.find((entry: { phase: string }) => entry.phase === phase)).toMatchObject({ calls: 1, inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 });
      }
      expect(JSON.parse((await usageRuns(['--json'], read))[0]!)[0]).not.toHaveProperty('phase');
    } finally {
      spy.mockRestore();
      store.close();
    }
  });
});

describe('usage runs --by role', () => {
  const read = () => usageInputs.map(logRow);

  it('prints role and site in descending calls order, and applies --run, --since and --json', async () => {
    const lines = await usageRuns(['--by', 'role'], read);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('classify  stream-llm  m  p/api  calls=2  input=10  output=7  usdKnown=3  unknownCostCalls=0  includedCalls=0  apiEquivalentUsd=0');
    expect(lines[1]).toStartWith('implement  agent-turn  m  p/api  calls=2');
    expect(lines[2]).toStartWith('(none)  agent-turn  m  p/api  calls=1');
    const unsorted = await usageRuns(['--by', 'role'], () => [logRow(usageInputs[4]!, 5), ...usageInputs.slice(0, 4).map(logRow)]);
    expect(unsorted.at(-1)).toStartWith('(none)  agent-turn  m  p/api  calls=1');

    let sinceMs: number | undefined;
    const filtered = await usageRuns(['--by', 'role', '--run', 'A', '--since', '1d', '--json'], (query) => {
      sinceMs = query.sinceMs;
      return read();
    });
    expect(typeof sinceMs).toBe('number');
    expect(sinceMs!).toBeGreaterThan(Date.now() - 86_400_000 - 5_000);
    expect(sinceMs!).toBeLessThanOrEqual(Date.now());
    expect(JSON.parse(filtered[0]!)).toEqual(rollupRunUsage(usageInputs.filter((item) => item.runId === 'A'), { by: 'role' }).sort((a, b) => b.calls - a.calls));
    expect(JSON.parse((await usageRuns(['--by', 'role', '--json'], read))[0]!)).toEqual(rollupRunUsage(usageInputs, { by: 'role' }));
  });

  it('leaves default CLI JSON keys and human run output unchanged', async () => {
    const defaultRows = JSON.parse((await usageRuns(['--json'], read))[0]!);
    expect(defaultRows).toEqual(rollupRunUsage(usageInputs));
    expect(defaultRows.every((item: object) => !('role' in item) && !('site' in item))).toBe(true);
    expect((await usageRuns([], read))[0]).toBe('A  m  p/api  hosts=h1,h2  calls=3  input=17  output=2  cacheRead=0  cacheCreation=0  reasoning=0  usdKnown=1.25  unknownCostCalls=1  includedCalls=1  apiEquivalentUsd=0.5');
  });

  it('rejects unknown axis with exit 2 before reading logs', async () => {
    const lines: string[] = [];
    const command = new Command();
    registerUsageCommand(command, { readRunLogs: () => { throw new Error('read logs'); },
      out: { log: (line) => lines.push(line) }, exit: (code) => { throw new Error(`exit ${code}`); } });
    await expect(command.parseAsync(['usage', 'runs', '--by', 'nope'], { from: 'user' })).rejects.toThrow('exit 2');
    expect(lines).toEqual(['⛔ --by 는 run | role | stage | phase | model | account | job']);
  });
});

describe('usage runs --by job', () => {
  it('rolls up tokens per jobKind via rollupRunUsage by job, without first-row model representatives', () => {
    const rows = rollupRunUsage([
      { runId: 'A', jobKind: 'dev', model: 'm1', billingProvider: 'p', billing: 'api', hostId: 'h1', inputTokens: 10, outputTokens: 2, cost: { kind: 'known', usd: 1 } },
      { runId: 'B', jobKind: 'dev', model: 'm2', billingProvider: 'p', billing: 'api', hostId: 'h2', inputTokens: 5, outputTokens: 1, cost: { kind: 'actual', usd: 2 } },
      { runId: 'C', jobKind: 'search', model: 'm1', billingProvider: 'p', billing: 'api', hostId: 'h1', inputTokens: 7 },
    ], { by: 'job' });
    expect(rows).toHaveLength(2);
    const dev = rows.find((row) => row.jobKind === 'dev')!;
    expect(dev).toEqual({
      runId: '(all)', jobKind: 'dev', hostIds: ['h1', 'h2'], calls: 2,
      inputTokens: 15, outputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
      reasoningOutputTokens: 0, usdKnown: 3, unknownCostCalls: 0, includedCalls: 0, apiEquivalentUsd: 0,
    });
    expect(dev).not.toHaveProperty('model');
    expect(dev).not.toHaveProperty('billingProvider');
    expect(dev).not.toHaveProperty('billing');
    expect(rows.find((row) => row.jobKind === 'search')).toMatchObject({ calls: 1, inputTokens: 7, hostIds: ['h1'] });
    expect(rollupRunUsage([
      { runId: 'A', jobKind: 'dev', model: 'm1', billingProvider: 'p', billing: 'api', inputTokens: 3 },
      { runId: 'B', jobKind: 'search', model: 'm1', billingProvider: 'p', billing: 'api', inputTokens: 4 },
    ], { by: 'job' })).toHaveLength(2);
  });

  it('aggregates the call-specified jobKind, retaining the token counts and the (none) bucket', async () => {
    const inputs = [
      { runId: 'job-run', jobKind: 'dev', model: 'm', hostId: 'h1', inputTokens: 5, outputTokens: 2 },
      { runId: 'job-run', jobKind: 'dev', model: 'm', hostId: 'h1', inputTokens: 3, outputTokens: 1 },
      { runId: 'job-run', jobKind: 'search', model: 'm', hostId: 'h2', inputTokens: 7 },
    ];
    const read = () => [...inputs, { runId: 'job-run', model: 'm', hostId: 'h1', inputTokens: 9 }].map(logRow);
    const rows = JSON.parse((await usageRuns(['--by', 'job', '--json'], read))[0]!);
    expect(rows.find((entry: { job: string }) => entry.job === 'dev')).toMatchObject({ calls: 2, inputTokens: 8, outputTokens: 3, hostIds: ['h1'] });
    expect(rows.find((entry: { job: string }) => entry.job === 'search')).toMatchObject({ calls: 1, inputTokens: 7, hostIds: ['h2'] });
    expect(rows.find((entry: { job: string }) => entry.job === '(none)')).toMatchObject({ calls: 1, inputTokens: 9 });
    const lines = await usageRuns(['--by', 'job'], read);
    expect(lines.some((line) => line.startsWith('job=dev  hosts=h1  calls=2  input=8  output=3'))).toBe(true);
    const defaults = JSON.parse((await usageRuns(['--json'], read))[0]!);
    expect(defaults).toEqual(rollupRunUsage(read().map((entry) => JSON.parse(entry.data!))));
    expect(defaults[0]).not.toHaveProperty('jobKind');
    expect(defaults.every((item: object) => !('job' in item))).toBe(true);
  });

  it('passes a jobKind-specified LLM stream through the usage ledger and the actual CLI aggregation', async () => {
    const provider: LLMProvider = {
      name: 'meter-test', defaultModel: 'meter-model', available: () => true,
      async *chat() { yield 'ok'; },
      async *streamChat() {
        yield { type: 'usage', usage: { inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 } };
        yield { type: 'text', delta: 'ok' };
      },
    };
    const store = new LogStore(':memory:');
    const observed: Record<string, unknown>[] = [];
    const original = debug.log.bind(debug);
    const spy = spyOn(debug, 'log').mockImplementation((category, event, data, options) => {
      if (category === 'llm.usage' && event === 'llm-usage') {
        observed.push(data as Record<string, unknown>);
        store.insertBatch([{ rec: { ts: '2026-10-20T00:00:00Z', category, event, data: data as Record<string, unknown> }, surface: 'tui' }]);
      } else original(category, event, data, options);
    });
    try {
      // #36422: the test universe defaults to the fake LLM — streamLLM only lets an
      // injected fixture provider own the turn with preferExplicitProvider
      // (streamLLMWithTools already does, cf. llm.ts "owns this turn").
      expect(await streamLLM([{ role: 'user', content: 'measure' }], () => {}, { provider, preferExplicitProvider: true, usageJobKind: 'dev' })).toBe('ok');
      expect(await streamLLMWithTools([{ role: 'user', content: 'measure' }], { onText() {}, dispatchTool: async () => 'unused' }, { provider, usageJobKind: 'deploy' })).toBe('ok');
      expect(await streamLLM([{ role: 'user', content: 'measure' }], () => {}, { provider, preferExplicitProvider: true })).toBe('ok');
      expect(observed).toHaveLength(3);
      expect(observed[0]).toMatchObject({ jobKind: 'dev', inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 });
      expect(observed[1]).toMatchObject({ jobKind: 'deploy', inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 });
      expect(observed[2]).not.toHaveProperty('jobKind');
      const read = (query: Parameters<LogStore['query']>[0]) => store.query(query);
      const ledgerTokens = observed
        .filter((data) => data.jobKind === 'dev')
        .reduce((sum: number, data) => sum + (Number(data.inputTokens) || 0) + (Number(data.outputTokens) || 0), 0);
      const rows = JSON.parse((await usageRuns(['--by', 'job', '--json'], read))[0]!);
      const devRow = rows.find((entry: { job: string }) => entry.job === 'dev');
      expect(devRow).toMatchObject({ calls: 1, inputTokens: 23, outputTokens: 7, cacheReadInputTokens: 4 });
      expect(devRow.inputTokens + devRow.outputTokens).toBe(ledgerTokens);
      expect(rows.find((entry: { job: string }) => entry.job === 'deploy')).toMatchObject({ calls: 1, inputTokens: 23, outputTokens: 7 });
      expect(rows.find((entry: { job: string }) => entry.job === '(none)')).toMatchObject({ calls: 1, inputTokens: 23, outputTokens: 7 });
      expect(JSON.parse((await usageRuns(['--json'], read))[0]!)[0]).not.toHaveProperty('jobKind');
    } finally {
      spy.mockRestore();
      store.close();
    }
  });
});
