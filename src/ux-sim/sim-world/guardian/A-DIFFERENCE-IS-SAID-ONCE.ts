// A-DIFFERENCE-IS-SAID-ONCE (12-31): the guardian's comparison of its books wrote 106,416 rows in ten days, 1,367 different ones.
// Fourteen lines stood there 1,699 times each: every rented server «not in els/hosts.json», the seat word «local» «not registered»,
// the two stopped standby machines «not declared». Here: (1) those three are no differences any more, and the real ones still are;
// (2) the same answer to the same difference is written once, again when it changes, and again when it had gone and came back.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repairSanity } from '../../../guardian/heal-sanity.js';
import { hostLedgerSanity, type Finding, type Sources } from '../../../guardian/host-sanity.js';
import { UNBOUNDED } from '../../../loops/step-budget.js';
import type { SimWorldScenario } from '../types.js';

const policy = { idle_min: 30, watch_min: 30, pinned_hours: 24, pinned_cpu: 95, interval_min: 10, disk_passes: 2, pane_timeout_ms: 1000, budget_ms: 60_000, mirror_seed_timeout_ms: 1000, max_age_min: 30, roles: {} };
const row = (host: string, more: Record<string, unknown>) => ({ host, roles: [], tags: [], state: 'active', health: 'healthy', paid: false, paidApproved: false, hq: false, ...more });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-DIFFERENCE-IS-SAID-ONCE',
  title: 'A comparison without meaning is no finding, and the same answer to a real difference is written once',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'said-once-'));
    try {
      mkdirSync(join(root, 'host-registry'), { recursive: true });
      const fed = join(root, 'federation.yaml'), els = join(root, 'els-hosts.json');
      // (1) the books: an owned computer, a rented server, a stopped standby, and a server that was retired
      const sources = {
        policy, disks: new Map(), panes: [],
        registry: [
          row('made-up-own', {}),
          row('made-up-rented', { tags: ['billing:spot', 'cloud:gcp'], paid: true, paidApproved: true }),
          row('made-up-standby', { tags: ['billing:ondemand', 'cloud:gcp'], health: 'reserved' }),
          row('made-up-retired', { state: 'retired', health: 'unhealthy' }),
        ],
        federation: { hosts: ['made-up-rented', 'made-up-retired'], seats: { OP: 'local', 'HAND-X': 'made-up-retired' }, path: fed },
        els: { hosts: [], path: els },
      } as unknown as Sources;
      const compared = hostLedgerSanity(sources).filter(f => f.kind === 'registered-not-declared' || f.kind === 'declared-not-registered')
        .map(f => `${f.kind} ${f.host} ${f.detail.startsWith(fed) ? 'federation' : 'els'}`).sort();
      assert.deepEqual(compared, [
        'declared-not-registered made-up-retired federation',   // real: a seat still points at a machine that is gone
        'registered-not-declared made-up-own els',              // real: an owned computer the terminal's list does not hold
        'registered-not-declared made-up-own federation',       // real
      ], `C1: the comparison finds what has no meaning, or misses what is real · ${JSON.stringify(compared)}`);
      for (const none of ['made-up-rented els', 'made-up-standby', ' local '])
        assert.ok(!compared.some(line => `${line} `.includes(none)), `C1: «${none.trim()}» is still a finding`);

      // (2) the log
      const at = (minute: number) => new Date(Date.parse('2026-12-31T11:00:00Z') + minute * 60_000);
      const lines = (): Array<Record<string, unknown>> => { try { return readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); } catch { return []; } };
      const round = async (minute: number, findings: Finding[]) => { const errors: string[] = []; await repairSanity(sources, findings, root, join(root, 'ledger.jsonl'), at(minute), {}, errors, UNBOUNDED, 60_000); assert.deepEqual(errors, []); };
      const disk: Finding = { kind: 'readiness-gap', host: 'made-up-own', detail: 'disk' }, other: Finding = { kind: 'readiness-gap', host: 'made-up-rented', detail: 'clock' };
      for (let minute = 0; minute < 30; minute += 10) await round(minute, [disk, other]);
      // C2: three rounds, the same two answers: two rows, not six
      assert.deepEqual(lines().map(l => [l.host, l.action]), [['made-up-own', 'incident'], ['made-up-rented', 'incident']], `C2: the same answer was written again · ${JSON.stringify(lines())}`);
      // C3: the answer changes: one new row, which says what it was before and for how many rounds
      await round(30, [{ ...disk, action: 'degrade' }, other]);
      assert.deepEqual(lines().slice(2).map(l => [l.host, l.action, l.was, l.sameFor]), [['made-up-own', 'degrade', 'incident', 2]], 'C3: a changed answer was not written once, with what it was');
      // E1: the difference is gone for a round and comes back: it is said again
      await round(40, [other]);
      await round(50, [{ ...disk, action: 'degrade' }, other]);
      assert.deepEqual(lines().slice(3).map(l => [l.host, l.action, l.was]), [['made-up-own', 'degrade', undefined]], 'E1: a difference that came back was not said again');
      // E2: the other one stood through all six rounds and has still one row; what is kept says how often it was the same
      assert.equal(lines().filter(l => l.host === 'made-up-rented').length, 1);
      const kept = JSON.parse(readFileSync(join(root, 'host-registry/heal-said.json'), 'utf8')) as Record<string, { again: number }>;
      assert.equal(kept['readiness-gap|made-up-rented|clock']?.again, 5, `E2: ${JSON.stringify(kept)}`);

      ctx.recorder.event('sanity.said-once', { findings: compared.length, rows: lines().length, rounds: 6 });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
