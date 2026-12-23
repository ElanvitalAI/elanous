import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { Command } from 'commander';
import { appendBeat, beatLedgerPath, makeBeat } from '../../../kit/heartbeat/index.js';
import { withElanOrgans, type ElanObservation, type ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import { liveElanOrganDeps } from '../../../kit/elan-resident/live.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { registerWorldGuideCommands } from '../../../nexus/world/guide/cli.js';
import { ORGANIZATION_SUMMARY_BYTES, readOrganizationModel, type DependencyEdge } from '../../../nexus/world/guide/organization.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FEDERATION-WORLD-MODEL-ONE',
  title: 'One expired Elan lease reaches every surviving Elan on the next tick',
  async run(ctx) {
    const root = ctx.universeRoot;
    const start = new Date('2026-12-09T00:00:00Z');
    const next = new Date('2026-12-09T00:01:00Z');
    const home = join(root, 'loop-agents', 'gate-desk');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: start.toISOString(), kpi: { lanesOverTarget: 2 } }));
    // The producer goes silent after this lease. The readers still have their next scheduled observation.
    appendBeat(makeBeat({ name: 'loop:gate-desk', saw: 1, everyMin: 1, endsAt: next.toISOString() }, start), beatLedgerPath(root));

    appendBeat(makeBeat({ name: 'loop:run-doctor', saw: 1, everyMin: 1 },
      new Date('2026-12-08T23:58:30Z')), beatLedgerPath(root));
    const graph = readOrganizationModel(root, start);
    const ids = graph.nodes.filter(n => n.kind === 'loop' || n.kind === 'elan').map(n => n.id).filter(id => id !== 'GATE-DESK');
    const spec: ElanResidentSpec = { selfCheck: { afterMin: 0 }, brain: {
      model: 'synthetic', timeoutSec: 1, picksMax: 1, perHourMax: 2,
    } };
    const checks: Array<{ name: string; ok: boolean }> = [];
    const liaison = parseYaml(readFileSync(join(import.meta.dir, '../../../../graphs/policies/liaison-map.yaml'), 'utf8')) as {
      actors?: Record<string, { up?: string; deputy?: string }>;
    };
    const gateOwner = liaison.actors?.['GATE-DESK']?.up ?? 'TC';
    const gateDeputy = liaison.actors?.['GATE-DESK']?.deputy ?? 'GUARDIAN';
    const gateOwnerPair = `${gateOwner}/${gateDeputy}`;
    for (const id of ids) {
      const prompts: string[] = [];
      const deps = liveElanOrganDeps(id.toLowerCase(), root, id);
      const choice = { action: 'recover', target: 'fixture', why: 'synthetic observation' };
      const body = withElanOrgans({
        observe: (): ElanObservation => ({ kpi: 1, subjects: [], facts: Array.from({ length: 13 }, () => 'local fact'),
          elan: { demand: 1, demandLine: 'synthetic', contradiction: 'exercise the brain', choices: [choice] } }),
        plan: () => [],
        actions: {},
      }, spec, { ...deps, receipt: undefined, contract: undefined, brain: () => ({
        async complete(_system, user) { prompts.push(user); return { text: '{"picks":[]}', model: 'synthetic' }; },
      }) });
      const state = emptyAgentState();
      const observe = (now: Date) => body.observe({ now, state, card: { id, kpi: { name: 'fixture', dir: 'at_most', target: 0 } } } as BodyCtx);
      await observe(start);
      const after = await observe(next);
      const row = `GATE-DESK | dead 1m | ${gateOwnerPair}`;
      const table = after.facts[0];
      checks.push({ name: id, ok: prompts.length === 2 && prompts[0]!.includes(`GATE-DESK | alive 0m | ${gateOwnerPair}`)
        && prompts[1]!.includes(row) && table?.startsWith('## Federation world model') === true && table.includes(row)
        && Buffer.byteLength(table) <= ORGANIZATION_SUMMARY_BYTES });
    }
    const readings = graph.nodes.find(n => n.id === 'GATE-DESK')?.kpis;
    checks.push({ name: 'KPI source and timestamp', ok: readings?.some(k => k.name === 'lanes_over_target'
      && k.value === 2 && k.observedAt === start.toISOString()) === true });
    checks.push({ name: 'zombie in the first missed window', ok: graph.nodes.find(n => n.id === 'RUN-DOCTOR')?.status === 'zombie' });
    checks.push({ name: 'independent observer roster', ok: ids.includes('GUARDIAN') && ids.includes('TRAIN-MANAGER') && ids.includes('DSP') });

    const output: string[] = [];
    const cli = new Command();
    registerWorldGuideCommands(cli.command('world'), { stateRoot: root, now: () => next, out: line => output.push(line) });
    await cli.parseAsync(['world', 'model', 'query', 'RELEASE-ROCKET', 'GATE-DESK', '--json'], { from: 'user' });
    const path = JSON.parse(output[0] ?? '{}').path as DependencyEdge[] | undefined;
    checks.push({ name: 'CLI dependency path', ok: path?.length === 2 && path[0]?.from === 'RELEASE-ROCKET'
      && path[0]?.to === 'TRAIN-MANAGER' && path[1]?.to === 'GATE-DESK' && path.every(e => e.source === 'pipeline.yaml') });
    for (const check of checks) ctx.recorder.event('federation-world-model.check', check);
    const failed = checks.filter(c => !c.ok).map(c => c.name);
    return failed.length ? { ok: false, reason: 'World model checks failed', diff: failed.join(', ') } : { ok: true };
  },
}];
