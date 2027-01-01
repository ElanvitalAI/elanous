// A-MISSING-MIX-IS-SAID — remove and corrupt an isolated copy of the real mix through each consumer.
import { cpSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debug } from '../../../debug/log.js';
import { BrainDoor, liveDoorIo } from '../../../kit/brain-door/live.js';
import { planHandSupply } from '../../../kit/hand-spawn/supply.js';
import { livePaceFacts } from '../../../kit/review-mix/live.js';
import { liveFallbackWeights } from '../../../graph-runner/body-handler.js';
import { liveAccountGate } from '../../../worker/fleet-pool-live.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import { loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { evaluateWeeklySubscriptionPacing, livePacing, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { requireLiveCapsuleBrain } from '../../../worker/fleet-capsule-brain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-MISSING-MIX-IS-SAID',
  title: 'A missing AI mix is reported to its caller and log',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'mix-pack');
    mkdirSync(dir, { recursive: true });
    cpSync(resolve('graphs/policies/llm'), dir, { recursive: true });
    const path = join(dir, 'mix.yaml');
    const original = readFileSync(path, 'utf8');
    const old = process.env.LLM_POLICY_PACK_DIR;
    process.env.LLM_POLICY_PACK_DIR = dir;
    try {
      const sentence = 'AI mix llm/mix.yaml is missing or broken.';
      const door = new BrainDoor({ ledgerPath: join(ctx.universeRoot, 'ledger'), now: () => Date.parse('2026-12-31T00:00:00Z'),
        gradeSteps: () => [], append: () => {}, buildFacts: () => ({ usage: [{ provider: 'codex', account: 'default', usedPercent: 20, status: 'ok' }],
          caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
      const paths: Record<string, () => unknown> = {
        weekly: () => evaluateWeeklySubscriptionPacing(null, {}, new Date('2026-12-31T00:00:00Z')).exceptions[0]?.detail,
        door: () => door.ask({ role: 'test', host: 'sim', candidates: [{ id: 'fixture', provider: 'codex', accounts: ['default'], billing: 'subscription', model: 'fixture', signin: null }] }),
        'live-door': () => liveDoorIo(ctx.universeRoot, ctx.universeRoot).buildFacts(door.policy().policy!, Date.parse('2026-12-31T00:00:00Z')),
        hands: () => loadClaudeHandsPolicy(),
        'hand-supply': () => planHandSupply(ctx.universeRoot, [], 0, null, null, Date.parse('2026-12-31T00:00:00Z')),
        capsule: () => requireLiveCapsuleBrain({ ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_LLM_PROVIDER: 'fixture', ELANOUS_LLM_MODEL: 'fixture' }),
        pacing: () => livePacing(),
        'review-pace': () => livePaceFacts(),
        'body-fallback': () => liveFallbackWeights(),
        'pool-gate': () => liveAccountGate(loadFleetPoolPolicy())('codex'),
      };
      // Populate the live memo before removing the file, so stale cached success cannot hide deletion.
      resetLivePacing();
      if (!livePacing()) return simWorldFailure('valid mix setup', 'live pacing did not load');
      const observed: Record<string, unknown> = {};
      for (const state of ['missing', 'broken']) {
        if (state === 'missing') unlinkSync(path); else writeFileSync(path, '[broken');
        for (const [name, call] of Object.entries(paths)) {
          debug.flush();
          const previousFile = readFileSync(debug.path(), 'utf8');
          const before = debug.events().filter(e => e.category === 'llm-mix' && e.event === sentence).length;
          let answer: unknown;
          try { answer = call(); } catch (e) { answer = e instanceof Error ? e.message : String(e); }
          const after = debug.events().filter(e => e.category === 'llm-mix' && e.event === sentence).length;
          debug.flush();
          const persisted = readFileSync(debug.path(), 'utf8').slice(previousFile.length).split('\n').some(line => {
            try { const row = JSON.parse(line); return row.category === 'llm-mix' && row.event === sentence; } catch { return false; }
          });
          observed[`${state}:${name}`] = { answer, logged: after > before, persisted };
          if (answer !== sentence || after <= before || !persisted) return simWorldFailure('missing mix caller and log', JSON.stringify(observed));
        }
      }
      writeFileSync(path, original);
      if (!livePacing()) return simWorldFailure('restored mix', 'live pacing did not recover');
      ctx.recorder.event('missing-mix', observed);
      return { ok: true };
    } finally {
      resetLivePacing();
      if (old === undefined) delete process.env.LLM_POLICY_PACK_DIR;
      else process.env.LLM_POLICY_PACK_DIR = old;
    }
  },
}];
