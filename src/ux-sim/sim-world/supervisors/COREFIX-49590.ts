import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type ElanImplementState } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49590', title: 'Legacy lease failure history at the shipped tick',
  async run(ctx) {
    const before = process.env.ELANOUS_STATE_DIR, beforeSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    try {
      const problems: string[] = [];
      for (const part of ['C1', 'E1', 'U1'] as const) {
        for (const legacy of part === 'E1' ? [true, false] : [true]) {
          try {
            const root = join(ctx.universeRoot, `fix-49590-${part}-${legacy}`), home = implementHome(root, 'DSP');
            mkdirSync(home, { recursive: true });
            const now = new Date('2026-12-22T00:00:00Z'), head = 'a'.repeat(40), cell = 'LAND-REPAIR-49590';
            const initial: ElanImplementState = { leases: [{ cell, pr: 49590, kind: 'repair', body: 'subagent', door: 'subagent',
              brain: legacy ? 'agy' : 'codex', run: 'old-run', startHead: head, startedAt: new Date(now.getTime() - 600000).toISOString(),
              n: legacy ? 2 : 1, // Between two bodies of one tier the choice is a weighted draw since #56819, so the other body is already tried here.
              tried: legacy ? ['main-thread', 'subagent:codex', 'subagent:agy'] : ['main-thread', 'harness-child', 'subagent:codex'],
              ...(legacy ? {} : { failedBodies: [] }), quietTicks: 0 }], closed: [] };
            writeFileSync(join(home, 'state.json'), JSON.stringify(initial));
            writeFileSync(join(home, 'ledger.jsonl'), Array.from({ length: 4 }, () => JSON.stringify({ at: now.toISOString(), do: 'harvest', body: 'subagent' })).join('\n') + '\n');
            const starts: string[] = [], stops: string[] = [];
            const world: ElanImplementWorld = {
              now: () => now, board: () => ({ version: '9.9.9', cells: [{ id: cell, status: 'yellow', updatedAt: now.toISOString() }] }),
              openPrs: () => new Map([[49590, { number: 49590, head, branch: 'fix/49590' }]]), commitsSince: () => 0,
              weights: () => ({ codex: 10, agy: 9, claude: 8 }), prescriptions: () => [],
              doors: {
                'main-thread': { async start() { starts.push('main-thread'); return { run: 'main' }; }, async observe() { return { state: 'working' }; }, async stop() {} },
                'harness-child': { async start() { starts.push('harness-child'); return { run: 'harness-run' }; }, async observe() { return { state: 'working' }; }, async stop() {} },
                subagent: { async start(t) { starts.push(`subagent:${t.brain}`); return { run: 'subagent-run' }; }, async observe() { return { state: 'ended' }; }, async stop(l) { stops.push(l.run); } },
              },
            };
            const result = await runElanImplementTick(root, 'DSP', world, loadElanImplementPolicy());
            const saved = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as ElanImplementState;
            const expected = legacy ? 'harness-child' : 'subagent:agy';
            const observed = starts.join(',') || '(none)';
            if (result.status !== 'ok' || observed !== expected || stops.join(',') !== 'old-run' || saved.leases[0]?.body !== (legacy ? 'harness-child' : 'subagent'))
              problems.push(`${part}: expected ${expected}, one stopped old-run and saved replacement; observed start=${observed}, stop=${stops.join(',') || '(none)'}, saved=${saved.leases[0]?.body ?? '(none)'}, status=${result.status}`);
          } catch (e) { problems.push(`${part}: expected completed tick, observed ${String(e)}`); }
        }
      }
      if (problems.length) return simWorldFailure(problems.join('\u2028'));
      return { ok: true };
    } finally {
      if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before;
      if (beforeSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = beforeSource;
    }
  },
}];
