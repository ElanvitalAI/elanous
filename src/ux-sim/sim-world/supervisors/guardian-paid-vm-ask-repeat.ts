import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, runGuardian, type GuardianView } from '../../../guardian-agent/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { PAID_VM_CARD_FALLBACK, SINCE_KEY } from '../../../kit/paid-vm-card-gate/index.js';
import { evaluateGuardianPermission } from '../../../kit/guardian-stable/index.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'GUARDIAN-PAID-VM-ASK-REPEAT';
const spotGraph = 'guardian-spot-workers';
const repo = resolve(import.meta.dir, '../../../..');

export function replayPaidVmDemand(root: string, now: Date, standing: 'valid' | 'default' | 'expired' | 'missing' | 'backdated' | 'incomplete' | 'unreadable' | 'on-demand' | 'revoked' | 'unsigned') {
  const ledger = new DecisionLedger({ stateDir: root, now: () => now,
    resolveVersion: () => ({ released: null, dev: null, codename: null }),
  });
  if (standing === 'backdated') {
    for (const [decidedAt, until] of [
      ['2026-12-14T01:00:00Z', '2026-12-15T01:00:00Z'],
      ['2026-12-14T00:00:00Z', '2026-12-14T01:00:00Z'],
    ]) {
      ledger.recordSeatDecision({
        seat: 'OP', title: 'paid_vm_standing', delegation: 'VM capacity', decidedAt,
        decision: JSON.stringify({ decision: 'no', prefer: 'spot', until }),
      });
    }
  } else if (standing === 'unreadable') {
    mkdirSync(ledger.path, { recursive: true });
  } else if (standing !== 'missing') {
    const until = ['valid', 'incomplete', 'on-demand', 'revoked', 'unsigned'].includes(standing) ? '2026-12-15T00:00:00Z' : now.toISOString();
    ledger.recordSeatDecision({
      seat: standing === 'unsigned' ? 'TC' : 'OP', title: 'paid_vm_standing', delegation: 'VM capacity',
      decision: JSON.stringify({ decision: standing === 'revoked' ? 'revoke' : 'no', prefer: standing === 'on-demand' ? 'on-demand' : 'spot', ...(standing === 'default' ? {} : { until }) }),
    });
  }
  if (standing === 'incomplete') appendFileSync(ledger.path, '{"type":');
  const db = openTriggerRegistry(root);
  try {
    registerTrigger(db, readTriggerDecl(join(repo, 'graphs', 'triggers', `${spotGraph}.yaml`), repo), { now, packageRoot: repo });
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    memory.setLevel('live', GUARDIAN_SUPERVISOR, 'scene fixture', now);
    // GUARDIAN-PAID-VM-CARD-GATE: the paid path needs idle 0 ∧ ready > ready_min held ≥ sustain_min — the fixture starts already held
    const state = memory.readState(); state.sent[SINCE_KEY] = new Date(now.getTime() - (PAID_VM_CARD_FALLBACK.sustainMin + 5) * 60_000).toISOString(); memory.writeState(state);
    const view: GuardianView = {
      now, ready: { total: 245, p0: 0 }, probes: [{ host: 'local-a', reachable: true, load1: 30, ncpu: 8 }], procs: new Map(), registry: new Map(), paidVmGate: PAID_VM_CARD_FALLBACK,
      hands: ['hand-a', 'hand-b'].map(seat => ({ seat, host: null, state: 'working', idleMs: 0 })),
    };
    const mail: string[] = [];
    const tick = () => runGuardian(view, {
      memory, kill: () => { throw new Error('scale tick cannot reap'); }, writeRoute: () => {}, audit: () => {},
      post: (key, to, _body, kind) => { if (to === 'OP' && kind === 'request') mail.push(key); return 1; },
    }, new Set(['scale']));
    tick();
    const pulseCompleted = memory.readState().lastTickAt === now.toISOString();
    const firstMail = mail.length;
    tick();
    return {
      firstMail, repeatMail: mail.length - firstMail,
      spotRequests: listFires(db, spotGraph).filter(f => f.status === 'retry-wait').length,
      spotCases: memory.cases().filter(c => c.kind === 'paid-escalate' && c.subject === 'standing-no → spot').length,
      autoPaidAllowed: evaluateGuardianPermission('paid-vm-start', { stateRoot: root }).allowed,
      pulseCompleted,
      readErrors: memory.cases().filter(c => c.kind === 'paid-escalate' && c.subject === 'standing-read-error').length,
    };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['', '-EDGES', '-EVENT'] as const).map(suffix => ({
  id: scene + suffix,
  title: {
    '': 'A valid OP refusal redirects repeat paid VM demand to the spot ladder',
    '-EDGES': 'Expired, absent and unreadable decisions preserve hourly OP requests; backdated decisions preserve the current refusal',
    '-EVENT': 'A pulse with 245 ready cells held 35 min, no idle hand and no local headroom requests spot',
  }[suffix],
  async run(ctx) {
    const now = new Date(Date.UTC(2026, 11, 14, 2, 30, ctx.seed % 60));
    const standing = { firstMail: 0, repeatMail: 0, spotRequests: 1, spotCases: 1, autoPaidAllowed: false, pulseCompleted: true, readErrors: 0 };
    const ordinary = { firstMail: 1, repeatMail: 0, spotRequests: 0, spotCases: 0, autoPaidAllowed: false, pulseCompleted: true, readErrors: 0 };
    const actual = suffix === '-EDGES'
      ? (['expired', 'missing', 'incomplete', 'unreadable', 'backdated'] as const).map(
        mode => replayPaidVmDemand(join(ctx.universeRoot, mode), now, mode),
      )
      : [replayPaidVmDemand(ctx.universeRoot, now, suffix === '-EVENT' ? 'default' : 'valid')];
    const expected = suffix === '-EDGES' ? [ordinary, ordinary, { ...ordinary, readErrors: 1 }, { ...ordinary, readErrors: 1 }, standing] : [standing];
    ctx.recorder.event('guardian-paid-vm-demand', { actual });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, actual }) };
  },
}));
