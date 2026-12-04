// Done-when 1: for 24 hourly observations, refused PRs are observed in shadow without launching a repair body.
// Done-when 2: after 24 hours the organ runs live and dispatches a repair for a refused PR.
// Done-when 3: the organ reports its re-landing rate against the manual-repair baseline and landings per hour.
// Synthetic receipts are evidence of the simulated behavior only, not 24 hours of real operation.
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveOrganFacts, loadOrgans, readOrganEvents, runOrganTick } from '../../../kit/elan-organ/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-LAND-REPAIR',
  title: 'Landing repair observation, live operation, and re-landing measurement',
  async run(ctx) {
    const loaded = loadOrgans().find(row => row.name === 'land-repair');
    if (!loaded?.spec) return { ok: false, reason: 'land-repair declaration unavailable', diff: 'land-repair declaration unavailable' };
    const spec = loaded.spec;
    const root = ctx.universeRoot;
    const ledger = join(root, 'land-graph', 'ledger.jsonl');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const start = Date.parse('2026-12-04T00:00:00.000Z');
    let lastMoves: Awaited<ReturnType<typeof runOrganTick>>['moves'] = [];
    let liveBody = false;
    for (let hour = 0; hour <= 24; hour++) {
      const now = new Date(start + hour * 3_600_000);
      writeFileSync(ledger, [101, 102, 103].map(pr => JSON.stringify({ at: now.toISOString(), pr, event: 'refused' })).join('\n') + '\n');
      for (const agent of ['dsp', 'run-doctor']) {
        const dir = join(root, 'loop-agents', agent);
        mkdirSync(dir, { recursive: true });
        const contract = join(dir, 'elan-contract.json');
        writeFileSync(contract, '{}');
        utimesSync(contract, now, now);
      }
      const facts = await liveOrganFacts(spec, root, now);
      ctx.recorder.step(`hour:${hour}`);
      const tick = await runOrganTick(spec, root, facts, now);
      ctx.recorder.event('land-repair.tick', { hour, pending: facts.pending?.length ?? null, moves: tick.moves.map(m => ({ kind: m.kind, shadow: m.shadow })), bodies: tick.state.slots.map(s => s.body ?? null) });
      if (hour < 24 && (facts.pending?.length !== 3 || tick.moves.some(m => !m.shadow) || tick.state.slots.some(s => s.body))) {
        return { ok: false, reason: 'shadow observation failed', diff: `hour ${hour}: expected three refused PRs and no live repair bodies` };
      }
      if (hour === 24) { lastMoves = tick.moves; liveBody = tick.state.slots.some(s => Boolean(s.body)); }
    }
    if (!liveBody || !lastMoves.some(m => m.kind === 'split' && !m.shadow)) {
      return { ok: false, reason: 'no live repair dispatch after 24 hours of observation', diff: 'after 24 hours: expected a live split for refused PRs; no live repair dispatch observed' };
    }
    // Fake ledger outcomes: two of three organ repairs and one of two manual repairs land over one hour.
    const at = new Date(start + 25 * 3_600_000);
    appendFileSync(ledger, [
      { pr: 101, event: 'landed', repair: 'organ' }, { pr: 102, event: 'landed', repair: 'organ' },
      { pr: 201, event: 'refused', repair: 'manual' }, { pr: 202, event: 'refused', repair: 'manual' },
      { pr: 201, event: 'landed', repair: 'manual' },
    ].map(row => JSON.stringify({ ...row, at: at.toISOString() })).join('\n') + '\n');
    const outcomeFacts = await liveOrganFacts(spec, root, at);
    await runOrganTick(spec, root, outcomeFacts, at);
    // Candidate measurement event contract: until the product emits it, the observation is absent, not zero.
    const measurement = readOrganEvents(root, 'land-repair', 1).find(e => e.type === 'organ.land-repair.measurement');
    ctx.recorder.event('land-repair.measurement', { measurement: measurement ?? null });
    if (measurement?.organRelandingRate !== 2 / 3 || measurement?.manualRelandingRate !== 1 / 2 || measurement?.landingsPerHour !== 2) {
      return { ok: false, reason: 're-landing and hourly contribution measurements unavailable', diff: 'expected measured rates 2/3 vs manual 1/2 and 2 landings/hour' };
    }
    return { ok: true };
  },
}];
