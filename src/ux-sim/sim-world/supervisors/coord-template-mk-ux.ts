// COORD-TEMPLATE-MK-UX: exercise the registered graph's decision observer and scale dispatcher with synthetic inputs.
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadScaleState, type ScaleWorkItem } from '../../../kit/loop-scale-out/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { kpiReadings } from '../../../loop-agent/v3/listed.js';
import { scaleDispatchOnce, type ScaleDispatchDeps } from '../../../loop-agent/v3/scale-dispatch.js';
import { shadowAgreementObserve } from '../../../loop-agent/v3/shadow-agreement-observe.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SEATS = ['MK', 'UX'] as const;
const fail = (reason: string, observed: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: JSON.stringify(observed),
});

function loadCoordinator(seat: string) {
  return lintAgentDir(join(REPO, 'graphs/loop-agents', `${seat.toLowerCase()}-super-agent`), {
    triggersDir: join(REPO, 'graphs/triggers'),
  }).compiled;
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COORD-TEMPLATE-MK-UX',
  title: 'MK and UX share the TC coordinator graph, lease only their cells, and reach 90% decision agreement',
  async run(ctx) {
    const tc = loadCoordinator('TC');
    if (!tc) return fail('tc-template-missing', 'TC');
    const clock = new Date('2026-12-01T09:00:00Z');
    const registry = new WorkerRegistryStore(':memory:', () => clock);
    const mailDb = new Database(':memory:');
    try {
      mailDb.run('CREATE TABLE msg_messages (id INTEGER PRIMARY KEY, created_at TEXT, body TEXT, kind TEXT, intent TEXT, sender TEXT, refs_json TEXT)');
      const insert = mailDb.prepare("INSERT INTO msg_messages (created_at, body, kind, intent, sender) VALUES (?, ?, 'decision', 'decision', ?)");
      for (const seat of SEATS) {
        const agent = loadCoordinator(seat);
        const spec = agent?.shadowAgreement;
        if (!agent?.scale || !spec || agent.space !== seat || spec.targetSeat !== seat
          || agent.wake.registeredAs !== agent.id || agent.voice.channel !== `loop:${agent.id}`
          || agent.levels.start !== 'live' || JSON.stringify(agent.body) !== JSON.stringify(tc.body)) {
          return fail('coordinator-contract-drift', seat);
        }
        const nowMs = clock.getTime();
        const estDurationMs = agent.scale.queueAgeTargetMin * 60_000;
        const owners = new Map<string, string>();
        const work: ScaleWorkItem[] = [undefined, 'TC', 'OP', ...SEATS, seat].map((owner, i) => {
          const cell = `CELL-${i}`;
          if (owner) owners.set(cell, owner);
          return {
            id: `work-${ctx.seed}-${i}`, kind: 'generic', cell, head: 'synthetic',
            enqueuedAtMs: nowMs, estDurationMs, estCostUsd: 0,
          };
        });
        const dispatch: ScaleDispatchDeps = {
          agent, registry, nowMs, incoming: () => work,
          cellOwner: cell => owners.get(cell) ?? null,
          hosts: () => work.map(item => ({ name: `worker-${item.id}`, freeSlots: 1, healthy: true })),
          budgetGate: { authorize: () => ({ ok: true }) },
          supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {},
        };
        // Persist a pre-upgrade queue, then exercise both persisted and newly arriving items.
        scaleDispatchOnce({ ...dispatch, agent: { ...agent, policies: {} }, hosts: () => [] });
        owners.set(work[work.length - 1]!.cell, 'OP');
        const arrivals = work.map(item => {
          const cell = `NEW-${item.cell}`;
          const owner = owners.get(item.cell);
          if (owner) owners.set(cell, owner);
          return { ...item, id: `new-${item.id}`, cell, head: `new-${item.head}` };
        });
        scaleDispatchOnce({ ...dispatch, incoming: () => arrivals });
        const assigned = loadScaleState(registry, agent.id)?.active.map(row => row.lease.item) ?? [];
        const outOfScope = assigned.filter(item => owners.get(item.cell) !== seat);
        if (assigned.length !== 2 || outOfScope.length) return fail('assignment-scope-violation', { seat, assigned });

        mailDb.run('DELETE FROM msg_messages');

        const otherSeat = seat === 'MK' ? 'UX' : 'MK';
        const decision = (i: number) => (i + ctx.seed) % 2 === 0 ? 'approve' : 'hold';
        for (let index = 0; index < spec.minSamples; index++) {
          const category = spec.inScopeCategories[index % spec.inScopeCategories.length];
          insert.run(clock.toISOString(), `Category: ${category}\nCase ${index}\nDecision: ${decision(index)}`, seat);
        }
        insert.run(clock.toISOString(), 'Assignment request\nDecision: approve', seat);
        insert.run(clock.toISOString(), `Category: ${spec.inScopeCategories[0]}\nForeign case\nDecision: approve`, otherSeat);
        const home = join(ctx.universeRoot, agent.id);
        let unexpectedEvidence = false;
        let result;
        for (let processed = 0; processed <= spec.minSamples; processed += spec.maxPerTick) {
          result = await shadowAgreementObserve({
            stateRoot: ctx.universeRoot, home, targetSeat: spec.targetSeat, spec, now: () => clock, mailDb,
            llm: { async complete(_system, user) {
              const { records } = JSON.parse(user) as { records: { id: string; evidence: string }[] };
              return { model: 'fixture', text: JSON.stringify({ decisions: records.map(({ id, evidence }) => {
                const index = evidence.match(/^Case (\d+)$/m)?.[1];
                if (index === undefined || !evidence.includes('Decision: [redacted]')) unexpectedEvidence = true;
                const predicted = decision(Number(index));
                return { id, action: Number(index) === ctx.seed ? (predicted === 'approve' ? 'hold' : 'approve') : predicted };
              }) }) };
            } },
          });
          clock.setTime(clock.getTime() + spec.minModelIntervalMin * 60_000);
        }
        const kpis = kpiReadings(agent, filename => filename === 'shadow-agreement.json'
          ? JSON.parse(readFileSync(join(home, filename), 'utf8')) : null);
        const report = result?.report;
        if (unexpectedEvidence || !report || !report.goLiveEligible || report.inScopeTotal !== spec.minSamples
          || report.matched !== spec.minSamples - 1 || report.agreementPct < 90 || report.excludedByOwner.DSP !== 1
          || !kpis.some(kpi => kpi.name === 'shadow_agreement_pct' && kpi.ok)
          || !kpis.some(kpi => kpi.name === 'shadow_agreement_samples' && kpi.ok)) {
          return fail('decision-agreement-contract-failed', { seat, report, kpis, unexpectedEvidence });
        }
        ctx.recorder.event('sup:coord-template-mk-ux', {
          seat, assigned: assigned.length, outOfScopeAssignments: outOfScope.length,
          agreementPct: report.agreementPct, samples: report.inScopeTotal,
        });
      }
      return { ok: true };
    } finally {
      mailDb.close();
      registry.close();
    }
  },
}];
