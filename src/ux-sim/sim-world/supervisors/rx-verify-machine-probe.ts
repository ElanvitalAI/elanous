// RX-VERIFY-MACHINE-PROBE (B2 · crown 12-17 03:0x) — synthetic event: the TC organ prescribes on a front-red breach and takes one mail
// in a temp universe; every row it writes carries a machine verify, a prose verify and a self prescription are refused at write, and
// the due-time sweep re-reads a probe row (verified by the probe reader · unmeasured without one). Expected values are literals.
import { loadElanLedgerPolicy, readRx, rxRow, sweepRx, verifyIsMachine } from '../../../kit/elan-ledger/index.js';
import { intakeOrganMail, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { convenerOf, loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RX-VERIFY-MACHINE-PROBE',
  title: 'Every Rx verify is a machine probe · prose and self prescriptions are refused · the sweep re-reads probes at due',
  async run(ctx) {
    const p = loadElanLedgerPolicy();
    const organ = loadOrgans().find(e => e.spec?.id === 'tc')?.spec;
    if (!organ) return { ok: false, diff: 'TC organ did not load' };
    const now = new Date('2026-12-17T03:40:00.000Z');
    const port = ctx.recorder.wrapSeams({
      unread: () => [{ id: 31, from: 'BRD', kind: 'request', body: 'ready→claim 차단 원인 칸으로', at: now.toISOString() }],
      reply: () => {}, ack: () => {}, fileGoal: (id: string) => id, cosCard: () => true,
    });
    intakeOrganMail(organ, convenerOf(organ).agent!, ctx.universeRoot, now, port);
    const rows = readRx(prescriptionsPath(ctx.universeRoot, organ.id));
    const allMachine = rows.length > 0 && rows.every(r => verifyIsMachine(r.verify, p));
    const refused = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };
    const base = { id: 'tc:z', elan: 'TC', kpi: 'k', symptom: 's', door: 'd', due: '2026-12-17T04:10:00.000Z' };
    const prose = refused(() => rxRow({ ...base, actor: 'DSP', verify: '처방 확인됨' }, now, p));
    const self = refused(() => rxRow({ ...base, actor: 'TC', verify: 'k <= 0' }, now, p));
    const row = rxRow({ ...base, actor: 'DSP', verify: 'probe:pr-ready:47070' }, now, p);
    const read = sweepRx([row], new Date('2026-12-17T03:50:00.000Z'), () => null, p, () => true).map(s => s.to);
    const blind = sweepRx([row], new Date('2026-12-17T04:11:00.000Z'), () => null, p).map(s => s.to);
    const got = { verifies: rows.map(r => r.verify), allMachine, prose, self, read, blind };
    const want = { verifies: ['probe:door-ran:fleet-goal#mail31'], allMachine: true, prose: true, self: true, read: ['verified'], blind: ['handoff'] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `want ${JSON.stringify(want)} · got ${JSON.stringify(got)}` };
  },
}];
