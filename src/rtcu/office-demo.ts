import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { fanout, resolveSentence } from '../land-graph/win-scenario-fanout.js';

export function officeDemoPolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'skydive-office-demo.yaml'), 'utf8'));
  if (!Number.isFinite(p.memberCount) || !Array.isArray(p.plan) || typeof p.request !== 'string')
    throw Error('Invalid office demo policy');
  return { ...p, memberCount: Math.max(1, Math.min(3, Math.floor(p.memberCount))) } as {
    id: string; request: string; memberCount: number; selector: string; plan: string[];
  };
}
export interface OfficeMember { id: string; ready: boolean; tags: string[] }
export interface OfficeGate { stopped: boolean; supervisor: 'allow' | 'deny'; secureDesktop: boolean }
/** Transport seam for W77/W78/W80. No default adapter pretends to operate a PC.
 * Implementations must enforce the gate again atomically at action time.
 * verify must return a redacted screen-ledger reference, never raw capture pixels.
 */
export interface OfficeAdapter {
  gate(member: OfficeMember): Promise<OfficeGate>;
  prepare(member: OfficeMember): Promise<void>;
  verify(member: OfficeMember): Promise<{ verified: boolean; frame: string }>;
}
export async function runOfficeDemo(request: string, facts: readonly OfficeMember[], adapter: OfficeAdapter,
  observe: (event: string, data: Readonly<Record<string, unknown>>) => void, now = Date.now) {
  const started = now(), p = officeDemoPolicy();
  resolveSentence(request, [{ scene: p.id, says: [p.request.toLowerCase()] }]);
  const members = facts.filter(m => m.ready && p.selector.split(' ').every(t => m.tags.includes(t)));
  if (members.length !== p.memberCount || new Set(members.map(m => m.id)).size !== members.length)
    throw Error('Select exactly three distinct ready office PCs from world facts');
  observe('office.plan', { request, plan: p.plan, members: members.map(m => m.id) });
  const bundle = await fanout(members.map(member => ({ target: member.id, kind: 'ledger' as const,
    async run() {
      try {
        const guard = async () => {
          const gate = await adapter.gate(member);
          if (gate.secureDesktop) return 'needs-human';
          if (gate.stopped || gate.supervisor !== 'allow') return 'stopped';
          return null;
        };
        let blocked = await guard();
        if (blocked) return { result: blocked };
        await adapter.prepare(member); // Layer 1 precedes any screen work.
        blocked = await guard();
        if (blocked) return { result: blocked };
        const receipt = await adapter.verify(member);
        blocked = await guard(); // Never accept evidence after a stop or revoked verdict.
        if (blocked) return { result: blocked };
        return { result: receipt.verified && receipt.frame.trim() ? 'pass' : 'fail', lastFrame: receipt.frame };
      } catch { return { result: 'fail', reason: 'Member unavailable; inspect its receipt before retrying' }; }
    },
  })));
  const card = {
    kind: 'office-demo-result', mode: 'adapter',
    status: bundle.rows.some(r => r.result === 'needs-human') ? 'needs-human' : bundle.result,
    kpi: { endToEndSeconds: Math.max(0, now() - started) / 1000,
      pcsSucceeded: bundle.rows.filter(r => r.result === 'pass').length,
      humanTouches: 0, humanTouchesRequired: bundle.rows.filter(r => r.result === 'needs-human').length },
    rows: bundle.rows,
  };
  observe('office.result', card);
  return card;
}
export function renderOfficeDemo(card: Awaited<ReturnType<typeof runOfficeDemo>>) {
  return ['Office briefing — ' + card.status,
    `${card.kpi.pcsSucceeded}/${card.rows.length} PCs succeeded · ${card.kpi.endToEndSeconds}s · ${card.kpi.humanTouches} human touches`,
    ...card.rows.map(r => `${r.target}: ${r.result}${r.lastFrame ? ' · ' + r.lastFrame : ''}`),
    ...(card.kpi.humanTouchesRequired ? ['Needs human: approve UAC locally, then start a new verified run.'] : []),
  ].join('\n');
}
