// Replay #45350 with three wakes across a three-hour DSP definition outage.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { AgentBody, AgentPorts, BodyCtx } from '../../../loop-agent/runtime.js';
import { createFleetAuditBody, liveFleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SIM-SCENE-DSP-LINT-REFUSED',
    title: 'DSP lint refusal stops ticks, records one incident, and clears on recovery',
    async run(ctx) {
      const cards = join(ctx.universeRoot, 'loop-agents');
      const stateRoot = join(ctx.universeRoot, 'state');
      const yaml = join(cards, 'dsp', 'agent.yaml');
      cpSync(join(cardsRoot(), 'dsp'), join(cards, 'dsp'), { recursive: true });
      const clean = readFileSync(yaml, 'utf8');

      const fail = (reason: string, actual: unknown) =>
        ({ ok: false as const, reason, diff: JSON.stringify(actual) });
      const { policy } = loadIncidentPolicy();
      if (!policy) return fail('Incident policy unavailable', null);
      const incidents: IncidentIo = { stateRoot, policy, notify: () => {} };
      const rows = () => readIncidents(incidents).filter(row => row.key === 'agent-yaml-refused:dsp');
      const card = loadCard('dsp', cards);
      const memory = fileAgentMemory(stateRoot, 'dsp', card.supervisor);
      const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, incidents };
      const observations: string[] = [];
      const body: AgentBody = {
        observe({ now }) {
          observations.push(now.toISOString());
          return { kpi: null, subjects: [], facts: [] };
        },
        plan: () => [],
        actions: {},
      };
      const tick = (at: string) => supervisorTick(card, body, ports, new Date(at), cards);

      const auditor = loadCard('fed-auditor');
      const auditPolicies = {
        window_min: 60, stale_tick_min: 45, stale_cadence_x: 3, watch_only_breach_min: 60,
        false_green_unacted_min: 3, rung_wait_min: 30, heal_max_per_tick: 3, red_watch_only_min: 3,
        red_after_min: 60, score_partial_pct: 50, summary_lines_max: 8,
        w_outcome: 30, w_response: 20, w_proactive: 15, w_robust: 15, w_judgment: 10, w_sustain: 10,
      };
      const env = { stateRoot, card: auditor };
      const auditMemory = fileAgentMemory(stateRoot, auditor.id, auditor.supervisor);
      const auditBody = createFleetAuditBody(env, {
        members: () => [{ id: 'dsp', l0: card.supervisor, trigger: null, cadenceMin: null }],
        reading: liveFleetAuditDeps(env).reading,
        refire: () => ({ ok: false, line: 'Simulated trigger' }),
        post: () => 1,
        bus: () => 'posted',
        notify: () => true,
      });
      const audit = (at: string) => withPolicies(auditPolicies, async () => {
        const auditCtx: BodyCtx = { now: new Date(at), card: auditor, state: auditMemory.readState(), recall: null, level: 'live' };
        const obs = await auditBody.observe(auditCtx);
        await auditBody.actions.report!.run(at, { ...auditCtx, obs, by: auditor.address });
        const ledger = readFileSync(join(stateRoot, 'loop-agents', auditor.id, 'audit', 'latest.md'), 'utf8');
        return ledger.split('\n').find(line => line.startsWith('| dsp |')) ?? '';
      });

      await tick('2026-12-11T04:23:00.000Z');
      if (observations.length !== 1 || rows().length !== 0) return fail('Clean DSP baseline did not tick', { observations, rows: rows() });
      // Overlay the packaged definition with the same undeclared-reference shape as #44652.
      writeFileSync(yaml, clean.replace('$policies.working_hands_ratio_min', '$policies.working_hands_ratio_min_undeclared'));
      const outage = ['2026-12-11T04:24:00.000Z', '2026-12-11T05:54:00.000Z', '2026-12-11T07:24:00.000Z'];
      for (const [index, at] of outage.entries()) {
        const { def, report } = await tick(at);
        const incidentRows = rows();
        ctx.recorder.event('dsp.lint-refused', { at, error: report.error, observations: observations.length, incidents: incidentRows.length, count: incidentRows[0]?.meta.count });
        if (!def.refused?.errors?.some(error => error.includes('missing policy ref $policies.working_hands_ratio_min_undeclared')) ||
          report.error !== 'agent.yaml lint REFUSED: tick stopped') return fail('DSP did not refuse the undeclared policy reference', { def: def.refused, report });
        if (observations.length !== 1 || memory.readState().lastTickAt !== '2026-12-11T04:23:00.000Z') {
          return fail('DSP executed or wrote a tick during refusal', observations);
        }
        if (incidentRows.length !== 1 || incidentRows[0]?.state === 'resolved' || incidentRows[0]?.meta.count !== index + 1) {
          return fail('DSP refusal did not leave one merged open incident', incidentRows);
        }
        const entry = await audit(at);
        ctx.recorder.event('dsp.audit', { at, entry });
        if (!entry.includes('틱 정지')) return fail('Fleet audit did not record the DSP tick stop', entry);
      }

      writeFileSync(yaml, clean);
      const { def, report } = await tick('2026-12-11T07:25:00.000Z');
      const resolved = rows();
      const entry = await audit('2026-12-11T07:26:00.000Z');
      ctx.recorder.event('dsp.recovered', { observations, incidents: resolved.map(row => row.state), entry });
      if (def.refused || report.error || observations.join(',') !== '2026-12-11T04:23:00.000Z,2026-12-11T07:25:00.000Z' ||
        resolved.length !== 1 || resolved[0]?.state !== 'resolved' || resolved[0]?.meta.count !== 3 || !entry || entry.includes('틱 정지')) {
        return fail('First clean tick did not resume DSP and resolve its single incident', { observations, resolved, entry });
      }
      return { ok: true };
    },
  },
];
