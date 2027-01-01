import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { coordinatorTickRecord } from '../../../loop-agent/v3/tick-kpi.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KPI-OK-NEEDS-EVERY-PRIMARY-MEASURED',
  title: 'Every primary must be measured before a coordinator reports success',
  async run(ctx) {
    // Isolate a real coordinator definition, adding a second independently measured primary.
    // Run the production supervisor and locked-tick writer, with the same flow wiring as the CLI.
    const root = join(ctx.universeRoot, 'cards');
    const dir = join(root, 'train-manager');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(ctx.universeRoot, 'triggers'), { recursive: true });
    const source = join(cardsRoot(), 'train-manager');
    const yaml = readFileSync(join(source, 'agent.yaml'), 'utf8');
    const primary = '  - { name: lands_per_hour, tier: primary, at_least: $policies.lands_per_hour_min, unit: "/h", source: situation }';
    if (!yaml.includes(primary)) return simWorldFailure('train-manager primary definition changed', 'fixture must extend the real coordinator');
    const demoted = yaml.replace(primary, '__PRIMARY_PLACEHOLDER__').replaceAll('tier: primary', 'tier: info');
    writeFileSync(join(dir, 'agent.yaml'), demoted.replace('__PRIMARY_PLACEHOLDER__', `  - { name: first_primary, tier: primary, at_least: 10, from: { file: measurements.json, path: first } }\n  - { name: second_primary, tier: primary, at_least: 10, from: { file: measurements.json, path: second } }`));
    copyFileSync(join(source, 'soul.md'), join(dir, 'soul.md'));
    copyFileSync(join(source, 'knowhow.md'), join(dir, 'knowhow.md'));
    const lint = lintAgentDir(dir, { triggersDir: join(ctx.universeRoot, 'triggers'), overlayPath: false });
    if (!lint.compiled) return simWorldFailure(JSON.stringify(lint.errors), 'fixture agent must compile');
    const card = loadCard('train-manager');
    const now = new Date();
    for (const [label, first, control, expected] of [
      ['met-unknown', 10, 0, null],
      ['unknown-control-failed', null, 1, null],
      ['missed-unknown', 0, 0, false],
      ['both-met', 10, 0, true],
    ] as const) {
      const state = join(ctx.universeRoot, label);
      const home = agentHome(state, card.id);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'measurements.json'), JSON.stringify({ at: now.toISOString(), first, ...(label === 'both-met' ? { second: 10 } : {}) }));
      const body = { observe: () => ({ kpi: control, subjects: [], facts: [] }), plan: () => [], actions: {} };
      await runLockedTick(home, () => coordinatorTickRecord(card.id, card.address, state, now, async flowKpi => {
        const ports = { memory: fileAgentMemory(state, card.id, card.supervisor), llm: null,
          post: () => null, beat: () => {}, flowKpi };
        const { report } = await supervisorTick(card, body, ports, now, root);
        return report;
      }, root));
      const tick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as Record<string, unknown>;
      ctx.recorder.event(label, { kpiOk: tick.kpiOk, flowKpiOk: tick.flowKpiOk, controlKpiOk: tick.controlKpiOk, kpiLine: tick.kpiLine });
      const controlExpected = control === 0;
      if (tick.kpiOk !== expected || tick.flowKpiOk !== expected || tick.controlKpiOk !== controlExpected ||
          !String(tick.kpiLine).startsWith(label === 'met-unknown' ? 'second_primary' : 'first_primary')) {
        return simWorldFailure(JSON.stringify({ label, tick, expected, controlExpected }), 'locked coordinator tick must report primary and control independently');
      }
    }
    return { ok: true };
  },
}];
