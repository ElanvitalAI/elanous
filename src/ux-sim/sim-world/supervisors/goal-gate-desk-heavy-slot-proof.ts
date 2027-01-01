// GOAL-GATE-DESK-HEAVY-SLOT-PROOF — real slot-ledger admission with fake hosts and a literal execution ledger.
import { join } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy, withTscSlot } from '../../../kit/tsc-radius/live.js';
import type { SlotPorts } from '../../../kit/tsc-radius/index.js';
import type { SimWorldScenario } from '../types.js';

type Receipt = { server: string; timestamp: number; jobType: 'full-type-check' | 'web-build'; lockOwner: 'gate-desk' | 'manual-tool' | 'web-build'; oppositeLane: 'gate-desk' | 'manual-tool' | 'web-build'; oppositeLaneVisible: boolean; state: string; reason?: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-DESK-HEAVY-SLOT-PROOF',
  title: 'Shared per-host heavy-work lock keeps gate-desk and manual-tool checks apart',
  async run(ctx) {
    const base = loadTscRadiusPolicy();
    const makeHost = (name: string, cores = 8) => {
      const policy = { ...base, slots: { ...base.slots, dir: join(ctx.universeRoot, name), waitSec: 0 } };
      const receipts: Receipt[] = [];
      const file = fileSlotPorts(policy.slots, () => {}, true);
      let now = 1_700_000_000_000;
      const ports: SlotPorts = { ...file, now: () => now, sleep: ms => { now += ms; }, memory: () => ({ totalGb: 128, availableGb: 128 }), cores: () => cores,
        heavyReceipt: receipt => receipts.push(receipt as Receipt) };
      return { policy, ports, receipts };
    };
    const a = makeHost('server-a');
    const run = <T>(host: ReturnType<typeof makeHost>, server: string, lane: 'gate-desk' | 'manual-tool' | 'web-build', kind: 'gate-full' | 'land-full', owner: string, body: () => T) =>
      withTscSlot(kind, owner, body, () => {}, 'tsgo', 0, { policy: host.policy, ports: host.ports, reservationGb: 14, lane, server, oppositeLane: lane === 'gate-desk' ? 'manual-tool' : 'gate-desk' });

    let manualBehindGate: unknown;
    const gate = run(a, 'server-a', 'gate-desk', 'gate-full', 'gate-precheck', () => {
      manualBehindGate = run(a, 'server-a', 'manual-tool', 'land-full', 'manual-request', () => 'must-not-run');
      return 'gate-ran';
    });
    const gateReceipt = a.receipts.find(row => row.lockOwner === 'gate-desk' && row.state === 'acquired');
    const manualQueued = a.receipts.some(row => row.lockOwner === 'manual-tool' && (row.state === 'queued' || row.state === 'refused'));
    if (gate !== 'gate-ran' || (manualBehindGate as { refused?: string })?.refused === undefined || !manualQueued || !gateReceipt || !gateReceipt.oppositeLaneVisible) {
      return { ok: false, reason: 'manual request was not recorded behind gate ownership', diff: JSON.stringify({ gate, manualBehindGate, receipts: a.receipts }) };
    }

    let gateBehindManual: unknown;
    const manual = run(a, 'server-a', 'manual-tool', 'land-full', 'manual-precheck', () => {
      gateBehindManual = run(a, 'server-a', 'gate-desk', 'gate-full', 'gate-request', () => 'must-not-run');
      return 'manual-ran';
    });
    const gateQueued = a.receipts.some(row => row.lockOwner === 'gate-desk' && row.state === 'queued' && row.reason?.includes('already running'));
    if (manual !== 'manual-ran' || !(gateBehindManual as { refused?: string })?.refused || !gateQueued) {
      return { ok: false, reason: 'gate request was not recorded behind manual ownership', diff: JSON.stringify({ manual, gateBehindManual, receipts: a.receipts }) };
    }

    let typeDuringWeb: unknown;
    const web = run(a, 'server-a', 'web-build', 'land-full', 'web-build', () => {
      typeDuringWeb = run(a, 'server-a', 'gate-desk', 'gate-full', 'type-during-web', () => 'must-not-run');
      return 'web-ran';
    });
    const webBlocked = a.receipts.some(row => row.jobType === 'full-type-check' && row.state === 'queued' && row.reason?.includes('web build'));
    const b = makeHost('server-b');
    const independent = run(b, 'server-b', 'gate-desk', 'gate-full', 'other-server', () => 'other-server-ran');
    const ledger = [...a.receipts, ...b.receipts];
    ctx.recorder.event('heavy-work-execution-ledger', { server: 'server-a', rows: ledger, oppositeLaneVisible: ledger.every(row => row.oppositeLaneVisible), hosts: ['server-a', 'server-b'], durationHours: 24 });
    if (web !== 'web-ran' || !webBlocked || !(typeDuringWeb as { refused?: string })?.refused || independent !== 'other-server-ran') {
      return { ok: false, reason: 'web-build exclusion or separate-server independence failed', diff: JSON.stringify({ web, typeDuringWeb, independent, receipts: ledger }) };
    }
    const forbidden = ledger.filter(row => row.state === 'acquired' && row.oppositeLaneVisible === false);
    if (forbidden.length !== 0 || ledger.some(row => !row.server || !Number.isFinite(row.timestamp) || !row.jobType || !row.lockOwner || !row.oppositeLane)) {
      return { ok: false, reason: 'execution ledger is incomplete or contains forbidden overlap', diff: JSON.stringify({ forbidden, ledger }) };
    }
    return { ok: true };
  },
}];
