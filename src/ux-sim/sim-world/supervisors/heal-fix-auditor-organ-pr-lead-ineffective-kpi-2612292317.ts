// Replay the three supplied pr-lead audit observations and prove queue hold isolation, automatic expiry, and signal preservation.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { fileAgentMemory, agentHome } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { seedAgent } from './fleet-audit.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD_101 = '1'.repeat(40);
const HEAD_102 = '2'.repeat(40);

function memoryQueue(lines: QueueLine[]) {
  const rows = lines.map(row => ({ ...row }));
  return {
    rows,
    read: () => rows.map(row => ({ ...row })),
    take(prs: number[]) {
      const drop = new Set(prs);
      for (let i = rows.length - 1; i >= 0; i--) if (drop.has(rows[i]!.pr)) rows.splice(i, 1);
    },
    requeue(back: QueueLine[]) {
      rows.unshift(...back.map(row => ({ ...row })));
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-AUDITOR-ORGAN-PR-LEAD-INEFFECTIVE-KPI-2612292317',
    title: 'Replay ineffective pr-lead KPI and prove queue hold isolation and expiry',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'pr-lead-audit');
      const times = [
        '2026-12-29T22:20:00.000Z',
        '2026-12-29T22:38:09.067Z',
        '2026-12-29T22:52:26.506Z',
        '2026-12-29T23:17:24.237Z',
      ];
      const values = [97.17228333333334, 108.738675, 108.738675, 117.678];
      const member: FleetMember = { id: 'pr-lead', l0: 'TC', trigger: null, cadenceMin: 15 };
      seedAgent(root, { id: member.id, l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
      let index = 0;
      const requests: Array<{ id: string; evidence: string }> = [];
      const deps: FleetAuditDeps = {
        members: () => [member],
        reading: (m, now, window) => readFleetReading(root, m, now, window),
        acctPolicy: () => readAcctPolicy(),
        refire: () => ({ ok: true, line: 'queued' }),
        post: () => null,
        bus: () => 'posted',
        notify: () => true,
        effectReading: () => ({ value: values[index]!, direction: 'lower' }),
        repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
      };
      const card = readGraphBody('supervisor-auditor-agent').card;
      const body = createFleetAuditBody({ stateRoot: root, card }, deps);
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
      for (index = 0; index < times.length; index++) {
        await tickAgent(card, body, ports, new Date(times[index]!), {
          graph: GRAPH_BODY_TICK,
          ...(card.policies ? { policies: card.policies } : {}),
        });
      }
      let audit: any;
      try {
        audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8'));
      } catch (e) {
        return simWorldFailure('audit JSON missing', String(e));
      }
      const prLead = audit.organs?.find((x: any) => x.id === 'pr-lead');
      const rounds = prLead?.rounds?.map((r: any) => ({
        at: r.at,
        actions: r.actions,
        before: r.before,
        after: r.after,
        change: r.change,
      }));
      const expected = [
        { at: '2026-12-29T22:38:09.067Z', actions: [], before: 97.17228333333334, after: 108.738675, change: 11.56639166666666 },
        { at: '2026-12-29T22:52:26.506Z', actions: [], before: 108.738675, after: 108.738675, change: 0 },
        { at: '2026-12-29T23:17:24.237Z', actions: [], before: 108.738675, after: 117.678, change: 8.939324999999997 },
      ];
      if (JSON.stringify(rounds) !== JSON.stringify(expected)) {
        return simWorldFailure('audit observations differ', JSON.stringify(rounds));
      }
      if (requests.length !== 1 || requests[0]?.id !== 'pr-lead' || JSON.stringify(JSON.parse(requests[0]!.evidence)) !== JSON.stringify(expected)) {
        return simWorldFailure('audit repair request lost its evidence', JSON.stringify(requests));
      }
      ctx.recorder.event('audit-pr-lead-observations', { rounds, requests });

      const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
      const t0 = Date.parse('2026-12-29T23:17:24.237Z');
      const holdMs = policy.intake.holdBackoffSec * 1000;
      let nowMs = t0;
      let holdActive = true;
      let phase: 'during' | 'before-expiry' | 'after-expiry' = 'during';
      const queue = memoryQueue([
        { pr: 101, note: `p1 receipt=101-green head=${HEAD_101}` },
        { pr: 102, note: `p1 receipt=102-green head=${HEAD_102}` },
      ]);
      const events: Record<string, unknown>[] = [];
      const landed: number[] = [];
      let ticks = 0;

      const result = await serveQueue({
        queue,
        now: () => nowMs,
        headsNow: prs => new Map(prs.map(pr => [pr, pr === 101 ? HEAD_101 : HEAD_102])),
        departureLease: () => ({ run: true, reason: 'holder' }),
        resolve: async prs => {
          const cars = [];
          const skipped = [];
          for (const pr of prs) {
            if (pr === 101 && holdActive) {
              skipped.push({ pr: 101, why: 'review FAIL: needs fix', hold: { head: HEAD_101 } });
            } else {
              cars.push({
                pr,
                head: pr === 101 ? HEAD_101 : HEAD_102,
                files: [`src/pr-${pr}.ts`],
                changedLines: 1,
                priorRefusals: 0,
                receipt: 'green' as const,
              });
            }
          }
          return { cars, skipped };
        },
        runTrain: async cars => {
          for (const c of cars) landed.push(c.pr);
          return { ...emptyTrainResult(), landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })) };
        },
        ledger: row => { events.push(row); },
        wait: async () => {
          ticks++;
          if (phase === 'during' && landed.includes(102)) {
            phase = 'before-expiry';
            nowMs = t0 + holdMs - 1;
          } else if (phase === 'before-expiry') {
            if (landed.includes(101)) return;
            phase = 'after-expiry';
            holdActive = false;
            nowMs = t0 + holdMs;
          }
          await Bun.sleep(1);
        },
        stop: () => landed.includes(101) && landed.includes(102) || ticks > 20,
      }, policy);

      if (JSON.stringify(landed) !== '[102,101]' || JSON.stringify(result.landed) !== '[102,101]') {
        return simWorldFailure('unrelated PR blocked or held PR did not expire and land', JSON.stringify({ landed, result, ticks }));
      }
      const parkedRow = events.find(e => e.event === 'train.parked' && e.pr === 101);
      const unparkRow = events.find(e => e.event === 'train.unpark' && e.pr === 101);
      if (!parkedRow || typeof parkedRow.why !== 'string' || !parkedRow.why.includes('review FAIL: needs fix') ||
          parkedRow.until !== new Date(t0 + holdMs).toISOString() || !unparkRow) {
        return simWorldFailure('failure signal or finite expiry missing', JSON.stringify({ parkedRow, unparkRow }));
      }
      ctx.recorder.event('queue-hold-isolation-and-expiry', { landed, parkedRow, unparkRow });
      return { ok: true };
    },
  },
];
