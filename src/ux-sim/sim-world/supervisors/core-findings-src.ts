// CORE-FINDINGS-SRC: observe the shipped fed KPI against synthetic train ledger records.
import { appendFileSync, chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';
import { llmUsageCachePath, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-SRC', title: 'Train supply verdict requires matching landed cars',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(join(home, '.grok'), { recursive: true }); mkdirSync(bin, { recursive: true });
    writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ fixture: { key: 'synthetic', expires_at: '2099-01-01T00:00:00Z' } }));
    writeFileSync(join(ctx.universeRoot, 'config.json'), JSON.stringify({ taskAgent: { repoUrl: 'https://github.com/example/private-fixture.git' }, tools: { selfImplement: { podChildDefault: 'off' } } }));
    writeFileSync(join(bin, 'kubectl'), '#!/bin/sh\necho fixture\n'); chmodSync(join(bin, 'kubectl'), 0o755);
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'docker'), 0o755);
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho fake-device-refused >&2\nexit 1\n'); chmodSync(join(bin, 'gh'), 0o755);
    const refusal = 'pod: Grok is unavailable under the current usage curve';
    const args = ['self', 'orchestrate', 'synthetic probe', '--substrate', 'pod', '--child-llm-provider', 'grok', '--no-pod-rebuild', '--no-supervise', '--json'];
    const launch = (signal?: AbortSignal, timeoutMs = 30000) => simCli(args, {
      mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['self', 'orchestrate']], timeoutMs, signal,
      env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}`, ELANOUS_HARNESS_ENTRANCE: 'harness-say' },
    });
    const snapshot = (accounts: Array<{ provider: 'grok'; account: string; usedPercent: number | null; resetsAt: number; status: 'ok' }>) =>
      writeLlmUsageSnapshot(llmUsageCachePath(ctx.universeRoot), { ts: Date.now(), accounts });
    const account = (name: string, usedPercent: number | null, resetsAt = Date.now() + 3600000) => ({ provider: 'grok' as const, account: name, usedPercent, resetsAt, status: 'ok' as const });
    snapshot([account('first', 85), account('second', 90)]);
    const blocked = (result: Awaited<ReturnType<typeof launch>>) => result.exitCode === 2 && (result.stdout + result.stderr).includes(refusal);
    const pod = await launch();
    const repeated = await launch();
    const simultaneous = await Promise.all([launch(), launch()]);
    const controller = new AbortController();
    controller.abort();
    const interrupted = await launch(controller.signal);
    const timeout = await launch(undefined, 1);
    const resumed = await launch();
    ctx.recorder.event('grok.pod', { codes: [pod.exitCode, repeated.exitCode, ...simultaneous.map(x => x.exitCode), interrupted.exitCode, resumed.exitCode] });
    if (![pod, repeated, ...simultaneous, resumed].every(blocked) || interrupted.exitCode === 0 || timeout.exitCode === 0 || !timeout.stderr.includes('timed out'))
      return simWorldFailure(JSON.stringify({ pod, repeated, simultaneous, interrupted, timeout, resumed }), 'explicit Grok curve refusal and repeated launches');
    // Unknown, expired, and an available second account must not be mistaken for an 85% block.
    for (const accounts of [[account('first', null)], [account('first', 85, Date.now() - 1000)], [account('first', 85), account('second', 0)]]) {
      snapshot(accounts);
      const result = await launch();
      if ((result.stdout + result.stderr).includes(refusal) || !(result.stdout + result.stderr).includes('gh auth token') || result.signal || result.stderr.includes('timed out'))
        return simWorldFailure(JSON.stringify(result), 'unknown, expiry and another account remain selectable');
    }
    const now = new Date('2026-12-19T06:00:00Z');
    const file = join(ctx.universeRoot, 'land-graph', 'train.jsonl');
    mkdirSync(join(ctx.universeRoot, 'land-graph'), { recursive: true });
    const at = '2026-12-19T05:30:00Z';
    const takes = [1, 2, 3].map(pr => ({ at, event: 'train.take', prs: [pr] }));
    const prev = getElanousConfigDirOverride(); const source = getElanousConfigDirOverrideSource();
    const measure = async (rows: object[]) => {
      writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      let output = '';
      const code = await runFedKpiCli({ window: '6h' }, { now: () => now, observeIdle: async () => null, print: text => { output = text; } });
      return { code, line: output.split('\n').find(line => line.startsWith('land train:')) ?? '' };
    };
    try {
      setElanousConfigDir(ctx.universeRoot, 'flag');
      const absent = await measure(takes);
      const unrelated = await measure([...takes, { at, event: 'train.landed', pr: 99 }]);
      const partial = await measure([...takes, { at, event: 'train.landed', pr: 1 }]);
      const complete = await measure([...takes, ...[1, 2, 3].map(pr => ({ at, event: 'train.landed', pr }))]);
      const retry = await measure([...takes, { at, event: 'train.take', prs: [1] }, ...[1, 2, 3].map(pr => ({ at, event: 'train.landed', pr }))]);
      const batch = [1, 2, 3].flatMap(i => [{ at, event: 'train.take', prs: [i * 10, i * 10 + 1] }, ...[i * 10, i * 10 + 1].map(pr => ({ at, event: 'train.landed', pr }))]);
      const multi = await measure(batch);
      const broken = await measure([{ at, event: 'train.take', prs: [10, 'broken'] }, ...takes.slice(1), ...[10, 2, 3].map(pr => ({ at, event: 'train.landed', pr }))]);
      const few = await measure([...takes.slice(0, 2), ...[1, 2].map(pr => ({ at, event: 'train.landed', pr }))]);
      const duplicate = await measure([...takes, ...[1, 1, 2, 3].map(pr => ({ at, event: 'train.landed', pr }))]);
      const future = await measure([...takes, ...[1, 2, 3].map(pr => ({ at: '2026-12-19T06:01:00Z', event: 'train.landed', pr }))]);
      const seen = [absent, unrelated, partial, complete, retry, multi, broken, few, duplicate, future];
      ctx.recorder.event('train.supply', { seen });
      if (seen.some(x => x.code !== 0) || !absent.line.includes('supply verdict: unmeasured') || !unrelated.line.includes('supply verdict: unmeasured') || !partial.line.includes('supply verdict: unmeasured') || !complete.line.includes('supply verdict: supply starvation') || !retry.line.includes('supply verdict: unmeasured') || !multi.line.includes('supply verdict: normal supply') || !broken.line.includes('supply verdict: unmeasured') || !few.line.includes('supply verdict: unmeasured') || !duplicate.line.includes('supply verdict: supply starvation') || !future.line.includes('supply verdict: unmeasured'))
        return simWorldFailure(JSON.stringify(seen), 'matching landing evidence required');
      writeFileSync(file, [...takes, ...[1, 2, 3].map(pr => ({ at, event: 'train.landed', pr }))].map(r => JSON.stringify(r)).join('\n') + '\n');
      appendFileSync(file, '{"event":"train.landed", broken\n');
      let brokenOutput = '';
      await runFedKpiCli({ window: '6h' }, { now: () => now, observeIdle: async () => null, print: text => { brokenOutput = text; } });
      if (!brokenOutput.includes('supply verdict: unmeasured')) return simWorldFailure(brokenOutput, 'broken ledger line cannot produce a verdict');
      rmSync(file);
      let missing = '';
      await runFedKpiCli({ window: '6h', json: true }, { now: () => now, observeIdle: async () => null, print: text => { missing = text; } });
      if ('landTrain' in JSON.parse(missing)) return simWorldFailure(missing, 'missing ledger is not a measured verdict');
      writeFileSync(file, takes.map(r => JSON.stringify(r)).join('\n') + '\n');
      let json = '';
      const jsonCode = await runFedKpiCli({ window: '6h', json: true }, { now: () => now, observeIdle: async () => null, print: text => { json = text; } });
      const jsonVerdict = (JSON.parse(json) as { landTrain?: { supplyVerdict?: string } }).landTrain?.supplyVerdict;
      if (jsonCode !== 0 || jsonVerdict !== 'unmeasured') return simWorldFailure(JSON.stringify({ jsonCode, jsonVerdict }), 'JSON verdict remains unmeasured');
      return { ok: true };
    } finally { if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir(); }
  },
}];
