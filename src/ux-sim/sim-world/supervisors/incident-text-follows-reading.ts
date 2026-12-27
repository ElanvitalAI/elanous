// Real incident ledger and resident Elan; only the measurements, clock and delivery are simulated.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, tick, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { liveAutoResolveFacts } from '../../../kit/incident/live.js';
import { runListedElan } from '../../../kit/elan-resident/declared.js';
import type { ElanResidentSpec } from '../../../kit/elan-resident/index.js';
import type { AgentKpi } from '../../../loop-agent/v3/agent-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const spec: ElanResidentSpec = { selfCheck: { afterMin: 1 }, brain: null, contract: { organs: { capsules: [], branches: [] }, silenceBusEveryMin: 60, activationGraceMin: 30, repairTo: 'RUN-DOCTOR' } };
const kpis: AgentKpi[] = [
  { name: 'capsules', dir: 'at_least', target: 2, unit: '', ref: null, from: 'value', fromFile: 'capsules.json' },
  { name: 'branches', dir: 'at_least', target: 100, unit: '', ref: null, from: 'value', fromFile: 'branches.json' },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-TEXT-FOLLOWS-READING', title: 'Incident notices follow current readings',
  async run(ctx) {
    const root = join(ctx.universeRoot, `${ctx.engine}-${ctx.seed}`); const home = join(root, 'loop-agents', 'sample'); mkdirSync(home, { recursive: true });
    const notices: IncidentNotice[] = [];
    const policy = loadIncidentPolicy().policy!;
    let clock = new Date('2026-12-20T22:51:00Z');
    const io: IncidentIo = { stateRoot: root, policy, notify: n => { notices.push(n); }, crownDecides: () => false, facts: liveAutoResolveFacts(root, { now: () => clock }) };
    const sweep = (at: string) => { clock = new Date(at); return tick(io, clock); };
    const key = 'elan-contradiction:sample:acted-0';
    const measure = (file: string, at: string, value: number | null) => writeFileSync(join(home, `${file}.json`), JSON.stringify({ at, value }));
    const pass = async (at: string) => {
      const messages: string[] = [];
      await runListedElan({ agentId: 'sample', address: 'SAMPLE', supervisor: 'TC-H-AX-3', stateRoot: root, home, now: new Date(at), spec, kpis, actions: [], ran: [], maxAgeMin: 1000, deps: { agentId: 'sample', existence: 'sample', brain: () => null }, post: (_k, _to, body) => messages.push(body) });
      return messages;
    };
    measure('capsules', '2026-12-20T22:51:00Z', 0); measure('branches', '2026-12-20T22:51:00Z', 10);
    await pass('2026-12-20T22:51:00Z');
    const first = await pass('2026-12-20T22:53:00Z');
    if (!first.length) return simWorldFailure('resident did not produce initial incident');
    raise(io, { key, owner: 'TC-H-AX-3', by: 'SAMPLE', severity: 'P0', detail: first[0]! }, new Date('2026-12-20T22:53:00Z'));
    measure('capsules', '2026-12-20T22:54:00Z', 1); measure('branches', '2026-12-20T22:55:00Z', 74);
    const second = await pass('2026-12-20T22:56:00Z');
    if (!second.length) return simWorldFailure('resident did not produce repeat incident');
    raise(io, { key, owner: 'TC-H-AX-3', by: 'SAMPLE', severity: 'P0', detail: second[0]! }, new Date('2026-12-20T22:56:00Z'));
    sweep('2026-12-20T23:08:00Z');
    const body = notices.at(-1)?.body ?? '';
    if (!body.includes('capsules 1 (measured 2026-12-20T22:54:00.000Z)') || !body.includes('branches 74 (measured 2026-12-20T22:55:00.000Z)')) return simWorldFailure('re-notification must show both current measurements and source timestamps', body);
    sweep('2026-12-20T23:23:00Z');
    if ((notices.at(-1)?.body ?? '').includes('CROWN')) return simWorldFailure('non-decision expiry must not name CROWN', notices.at(-1)?.body);
    measure('capsules', '2026-12-20T23:24:00Z', 2); measure('branches', '2026-12-20T23:24:00Z', null); await pass('2026-12-20T23:24:00Z');
    sweep('2026-12-20T23:25:00Z');
    if (readIncidents(io)[0]?.state === 'resolved') return simWorldFailure('unknown row must not close incident');
    measure('branches', '2026-12-20T23:26:00Z', 100); await pass('2026-12-20T23:26:00Z'); sweep('2026-12-20T23:27:00Z');
    if (readIncidents(io)[0]?.state !== 'resolved') return simWorldFailure('all monitored rows normal must close incident', JSON.stringify(readIncidents(io)[0]));
    return { ok: true };
  },
}];
