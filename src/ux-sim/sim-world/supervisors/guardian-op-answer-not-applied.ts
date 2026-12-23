// SIM-WORLD supervisors · GUARDIAN-OP-ANSWER-NOT-APPLIED (0.4.12 · OP 12-11)
// Proves on a temp lease ledger (real writeHost · real host-registry.yaml policy):
//   1. an OP «--health ready» proposal (a non-writer) is answered on the guardian's next pass — applied as loop:guardian,
//      one cognition row, one reply mail to OP — and the pass after that finds nothing pending;
//   2. a ready proposal for a host whose latest observation failed is refused (named), not applied;
//   3. a proposal by a proposer outside apply_from is left for CROWN, an over-age one expires (never applied late);
//   4. a ghost host's repeated guardian refusal («not in the registry») folds into one ledger row.
// Before the fix nothing read `world-host-proposal` rows (12-11: minih ready 80 min unanswered · gcp2 refusal ~680×/day).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostObservation, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { hostRowOf, writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import { consumeProposals, loadProposalPolicy } from '../../../resource-ledger/host-proposals.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { WorldHostCognitionEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), 'sim-guardian-proposals-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    const schema = loadHostTagSchema();
    const policy = loadProposalPolicy();
    const t0 = Date.parse('2026-12-11T01:00:00.000Z');
    const at = (min: number) => new Date(t0 + min * 60_000);
    const w = (x: Partial<HostWrite> & Pick<HostWrite, 'op' | 'host' | 'by'>, min: number) => writeHost({ reason: 'sim', ...x }, { ledgerPath: ledger, now: at(min), schema });
    const health = (host: string) => hostRowOf(foldWorld(readResourceLedger(ledger), at(0)).actors, host)?.health ?? null;
    const mails: Array<{ to: string; body: string }> = [];
    const pass = (min: number, pol = policy) => consumeProposals({
      now: at(min), policy: pol,
      events: () => readResourceLedger(ledger),
      write: x => writeHost(x, { ledgerPath: ledger, now: at(min), schema }),
      record: rows => recordWorldEvents(rows, ledger),
      reply: (_k, to, body) => { mails.push({ to, body }); },
    });

    // the world: two registered hosts held in maintenance by the guardian
    w({ op: 'add', host: 'host-a', by: 'GUARDIAN' }, 0); w({ op: 'set', host: 'host-a', by: 'GUARDIAN', health: 'sanitizing' }, 1);
    w({ op: 'add', host: 'host-b', by: 'GUARDIAN' }, 0); w({ op: 'set', host: 'host-b', by: 'GUARDIAN', health: 'sanitizing' }, 1);
    // host-b's latest probe failed
    recordHostObservations([hostObservation({ host: 'host-b', signal: 'ssh', ok: false, rc: 255, source: 'sim', by: 'GUARDIAN', at: at(5).toISOString() })], ledger);
    // an old proposal (over max_age) ⊕ one by a non-apply_from proposer ⊕ the two OP ready proposals
    w({ op: 'tag', host: 'host-a', by: 'OP', addTags: [], reason: 'stale' }, -(policy.maxAgeHours * 60 + 30));
    w({ op: 'restore', host: 'host-a', by: 'reconcile-proposal(sim)' }, 6);
    const pa = w({ op: 'set', host: 'host-a', by: 'OP', health: 'ready', reason: 'maint 5/5' }, 8);
    const pb = w({ op: 'set', host: 'host-b', by: 'OP', health: 'ready', reason: 'maint 5/5' }, 8);
    if (pa.result !== 'proposed' || pb.result !== 'proposed') return fail('op-write-not-a-proposal', { pa: pa.result, pb: pb.result });
    if (health('host-a') !== 'sanitizing') return fail('proposal-changed-the-row', health('host-a'));

    const r1 = pass(10);
    const verdicts = Object.fromEntries(r1.answered.map(a => [`${a.proposal.by}:${a.proposal.host}:${a.proposal.op}`, a.verdict]));
    const cognition = readResourceLedger(ledger).filter(e => e.event === 'world-host-cognition') as WorldHostCognitionEvent[];
    const r2 = pass(11);
    const afterFirst = { hostB: health('host-b'), mailsToOp: mails.filter(m => m.to === 'OP').length };
    // a re-proposal after the answer is a new request (never folded): host-b answers its probes again → applied
    const reB = w({ op: 'set', host: 'host-b', by: 'OP', health: 'ready', reason: 'maint 5/5' }, 12);
    recordHostObservations([hostObservation({ host: 'host-b', signal: 'ssh', ok: true, source: 'sim', by: 'GUARDIAN', at: at(13).toISOString() })], ledger);
    const r3 = pass(14);
    // Different tags remain pending independently; the per-tick cap serves them in order.
    w({ op: 'add', host: 'host-c', by: 'GUARDIAN' }, 30); w({ op: 'set', host: 'host-c', by: 'GUARDIAN', health: 'sanitizing' }, 30);
    w({ op: 'tag', host: 'host-c', by: 'OP', addTags: ['os:linux'], reason: 'tag 1' }, 31);
    w({ op: 'set', host: 'host-c', by: 'OP', health: 'ready', reason: 'ready' }, 32);
    w({ op: 'tag', host: 'host-c', by: 'OP', addTags: ['os:macos'], reason: 'tag 2' }, 33);
    const capped = pass(34, { ...policy, consumePerTick: 1 }).answered.map(a => `${a.proposal.op}:${a.proposal.reason}:${a.verdict}`);
    const next = pass(35, { ...policy, consumePerTick: 1 }).answered.map(a => `${a.proposal.op}:${a.proposal.reason}:${a.verdict}`);
    const last = pass(36, { ...policy, consumePerTick: 1 }).answered.map(a => `${a.proposal.op}:${a.proposal.reason}:${a.verdict}`);
    // the ghost: the guardian's own write for a host never registered, repeated every tick
    const ghost = Array.from({ length: 10 }, (_, i) => w({ op: 'set', host: 'ghost-1', by: 'GUARDIAN', health: 'down', reason: 'host-health: transport failures' }, 20 + i));
    const ghostRows = readResourceLedger(ledger).filter(e => e.event === 'world-host-proposal' && (e as { host?: string }).host === 'ghost-1').length;

    const obs = {
      seed: ctx.seed, verdicts, hostA: health('host-a'), hostB: afterFirst.hostB,
      cognition: cognition.length, mailsToOp: afterFirst.mailsToOp, secondPassAnswered: r2.answered.length,
      ghostResults: [...new Set(ghost.map(g => g.result))], ghostRows,
      reProposal: { result: reB.result, written: reB.events.length, answered: r3.answered.map(a => a.verdict), hostB: health('host-b') },
      capped, next, last, hostC: health('host-c'),
    };
    ctx.recorder.event('sup:guardian-op-answer-not-applied', obs);
    const want = {
      verdicts: { 'OP:host-a:tag': 'expired', 'reconcile-proposal(sim):host-a:restore': 'left-for-crown', 'OP:host-a:set': 'applied', 'OP:host-b:set': 'refused' },
      hostA: 'ready', hostB: 'sanitizing', cognition: 4, mailsToOp: 3, secondPassAnswered: 0, ghostResults: ['refused'], ghostRows: 1,
      reProposal: { result: 'proposed', written: 1, answered: ['applied'], hostB: 'ready' },
      capped: ['tag:tag 1:applied'], next: ['set:ready:applied'], last: ['tag:tag 2:applied'], hostC: 'ready',
    };
    const { seed: _s, ...got } = obs;
    if (JSON.stringify(got) !== JSON.stringify(want)) return fail('guardian-proposals-mismatch', { got, want });
    return { ok: true };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'GUARDIAN-OP-ANSWER-NOT-APPLIED',
    title: 'GUARDIAN-OP-ANSWER-NOT-APPLIED: the guardian answers the host registry proposal queue oldest-first (OP ready → applied next pass · failed probe → refused · stale → expired · non-apply_from → CROWN) and a ghost host refusal folds to one row',
    run: scene,
  },
];
