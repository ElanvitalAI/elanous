import { loadLoopViewPolicy, loopViewPolicyPath, loopLiveness } from '../../loop-agent/v3/loop-view.js';
import { createCoordHomeostasisBody } from '../../loop-agent/v3/coord-homeostasis-kind.js';
import { buildAgentDump, loadLoopDumpPolicy, loopDumpPolicyPath } from '../../loop-agent/v3/loop-dump.js';
import { homeostasisPolicyPath, loadHomeostasisPolicy, observeCycle } from '../../kit/coord-homeostasis/live.js';
import type { AgentCard } from '../../loop-agent/card.js';
import { MIN_MS, type Binder, type Recorder, type World } from './binder.js';

// Each context snapshot is JSONL, one last-tick observation per scheduled coordinator.
// Only the devices are synthetic. The dump, grading, prescription and next-cycle state are real.
export function bindHomeostasis(card: AgentCard, _address: string, stateRoot: string, _cards: string, repoRoot: string, world: World, rec: Recorder): Binder {
  const policy = loadHomeostasisPolicy(homeostasisPolicyPath(repoRoot));
  const { defaultCadenceMin: cadenceMin, staleAfterCadences } = loadLoopViewPolicy(loopViewPolicyPath(repoRoot));
  const dumpPolicy = loadLoopDumpPolicy(loopDumpPolicyPath(repoRoot));
  const sent = new Set<string>();
  const body = createCoordHomeostasisBody({ card, stateRoot }, {
    async observe(now) {
      const text = world.context['facts.jsonl'] ?? '';
      const ids = new Set<string>();
      const loops = text.split(/\r?\n/u).filter(line => line.trim()).map(line => {
        const fact = JSON.parse(line);
        const { id, lastTickAt } = fact ?? {};
        if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(id) || ids.has(id) ||
            typeof lastTickAt !== 'string' || !Number.isFinite(Date.parse(lastTickAt))) {
          throw new Error('facts.jsonl requires a unique coordinator id and lastTickAt timestamp');
        }
        ids.add(id);
        return buildAgentDump({
          id, name: id, address: id.toUpperCase(), host: '', space: '', l0: card.supervisor, rank: null,
          level: 'live', levelBy: 'yaml', lastTickAt, cadenceMin, staleAfterMin: cadenceMin * staleAfterCadences, refused: null,
          liveness: loopLiveness('live', (now.getTime() - Date.parse(lastTickAt)) / MIN_MS, cadenceMin, staleAfterCadences),
          llm: { voiceModel: null, turnsPerHour: null, voicePerHourMax: null }, judgeTurnsMs: [], rightsProfile: null,
          triggers: [{ graphId: id, stage: 'live', lastStatus: null, lastAt: lastTickAt, lastWindow: null, schedule: '' }],
          fires: [], journal: [], cases: [], exec: [], lastTick: null, kpis: [], kpiHistory: [],
          voiceTurnsMs: [], speak: [], incidents: [], logs: [], unreadable: [],
          mail: { unread: 0, oldestUnreadAt: null, unreadRows: [], sent: [] },
        }, now, dumpPolicy, policy.windowMin);
      });
      const at = now.toISOString();
      return observeCycle({ stateRoot, now, policy, ports: {
        dump: async () => ({ at, dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [], loops, seats: [],
          read: { bytes: Buffer.byteLength(text), full: 1, incremental: 0, ms: 0 } }),
        liaison: () => ({ owner: null, slaMin: null }), fleet: () => null, overduePromises: () => 0,
        infra: () => ({ ok: true, at, rows: [] }), retiredHosts: () => new Set(), hasDeputy: () => null,
        consumed: () => ({ complete: true, rows: [] }), drill: async () => null,
        post(key, to, message) {
          if (sent.has(key)) return null;
          sent.add(key);
          rec.events.push({ tick: rec.tick, kind: 'mail', to, detail: message.replaceAll(stateRoot, '<state>').slice(0, 300) });
          return sent.size;
        },
      } });
    },
  });
  return { body, worldKpi: () => null };
}
