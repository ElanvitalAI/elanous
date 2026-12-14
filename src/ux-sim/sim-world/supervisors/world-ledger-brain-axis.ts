import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse } from 'yaml';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { createBody, type Hand } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { graphOf, lintSupervisor } from '../../../loop-agent/v3/supervisor.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { readWorldHostBrains } from '../../../resource-ledger/world-summary.js';
import type { SimWorldScenario } from '../types.js';

const fixtureUrl = new URL('../../worlds/packs/supervisors/world-ledger-brain-axis.yaml', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORLD-LEDGER-BRAIN-AXIS',
  title: 'DSP declines the Claude hand on a Codex and Grok host',
  async run(ctx) {
    const { fixture } = parse(readFileSync(fixtureUrl, 'utf8')) as {
      fixture: { at: string; host: string; allowed: string[]; rejected_family: string; board_version: string };
    };
    const now = new Date(fixture.at);
    const card = loadCard('dsp');
    const compiled = ctx.engine === 'graph' ? lintSupervisor(card.id, undefined, { overlayPath: false }).compiled : null;
    if (ctx.engine === 'graph' && !compiled) return { ok: false, diff: 'DSP graph failed to compile' };
    const schema = loadHostTagSchema();
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    mkdirSync(dirname(ledgerPath), { recursive: true });
    const write = writeHost({
      op: 'add', host: fixture.host, by: schema.guardianWriters[0]!, reason: ctx.scenarioId,
      addTags: fixture.allowed.map(family => `brain:${family}`),
    }, { now, ledgerPath, schema });
    if (write.result !== 'applied') return { ok: false, diff: write.why };

    const rejected: Hand = { seat: 'HAND-A', state: 'idle', host: fixture.host, brainFamily: fixture.rejected_family };
    const allowed: Hand = { seat: 'HAND-B', state: 'idle', host: fixture.host, brainFamily: fixture.allowed[0] };
    const hints: string[] = [];
    const body = createBody({ stateRoot: ctx.universeRoot, card }, {
      readHands: () => [rejected, allowed],
      readHostBrains: at => readWorldHostBrains(at, ledgerPath),
      readCells: () => ({
        version: fixture.board_version,
        cells: [rejected, allowed].map(hand => ({ id: `READY-${hand.seat}`, title: 'Ready cell', status: 'yellow', paths: [] })),
      }),
      readHints: () => ({}),
      hint: (_cell, seat) => { hints.push(seat); },
      unhint: () => false,
      modelFor: () => ({ line: 'fixture', tier: 'easy' }),
      post: () => null,
      wake: () => 'ok',
    });
    let facts: readonly string[] = [];
    await tickAgent(card, {
      ...body,
      async observe(observeCtx) {
        const observation = await body.observe(observeCtx);
        facts = observation.facts;
        return observation;
      },
    }, {
      memory: fileAgentMemory(ctx.universeRoot, card.id, card.supervisor),
      post: () => null, beat: () => {}, speak: () => {}, llm: null,
    }, now, compiled ? { graph: graphOf(compiled), policies: compiled.policies } : {});
    ctx.recorder.event('dsp.host-brain-dispatch', { hints, facts });
    const exclusion = facts.some(fact => fact.includes(`Dispatch skipped ${rejected.seat}:`) && fact.includes('excluded on'));
    return hints.length === 1 && hints[0] === allowed.seat && exclusion
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ hints, facts }) };
  },
}];
