// TRIGGER-GROUP-SPLIT — the HQ list of 12-22: every clocked trigger GUARDIAN supervised when two new ones were refused for a day.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TriggerDecl } from './trigger-declaration.js';
import { groupBudgetOf, loadRunTimeoutPolicy, sizeGroupOf, triggerGroupOf, triggerGroupSummary } from './trigger-launch.js';
import { listTriggers, openTriggerRegistry, registerTrigger } from './trigger-registry.js';

const ROSTER = `
  brain-supply codex-mirror cond-watch-sweep cron-away-tick-9c25 cron-backtest-cycle-1c7c cron-buzz-dict-evolve-39e7 cron-buzz-discovery-0bf7
  cron-buzz-validate-6b20 cron-cloud-golden-image-drill-39d6 cron-collect-market-backbone-4d6e cron-collect-market-daily-c60f
  cron-contract-red-sweep-src-bc76 cron-dart-disclosure-alert-5ded cron-doc-map-report-7813 cron-elanous-backup-6469
  cron-elanous-msb1-mirror-push-e967 cron-feed-sync-1112-749b cron-graph-run-314f cron-harness-queue-tick-1435 cron-host-ready-eb38
  cron-hq-retire-old-daily cron-hq-survival-backup-daily-3d94 cron-hq-survival-backup-drill-04a8 cron-hq-survival-backup-prune-801c
  cron-hq-survival-backup-ready-b71b cron-hq-survival-backup-t1-d017 cron-hq-survival-backup-t2-1cda cron-image-bake-daily-mshq-79178-1236
  cron-loop-cron-steward-space-1e57 cron-loop-status-addb cron-market-posture-cycle-13de cron-memory-lifecycle-cycle-e392
  cron-mirror-freshness-watch-cdf4 cron-mirror-sync-2m-5006 cron-model-watch-ed43 cron-nightly-docops-b83a cron-oos-verify-f0df
  cron-ops-health-check-436d cron-outbound-flush-c599 cron-price-guard-cycle-ae3f cron-publish-internal-dist-4bb7 cron-red-sweep-diff-bf91
  cron-regime-refresh-cycle-7aa7 cron-remote-inbox-relay-b424 cron-repo-audit-weekly-e85c cron-retro-cycle-fddb cron-self-repair-signals-3602
  cron-silent-fallback-watch-865f cron-tmp-gc-minih-5faa cron-tmp-gc-minim5-e08a cron-tmp-gc-msb1-a646 cron-tmp-gc-mshq-878e cron-verify-restore-3e0f
  cron-weekly-alpha-1a2a cron-wt-hygiene-run-26f5 cron-x-breaking-alert-1373 decision-bus fed-analyst-agent federation-health-sweep gh-mirror
  guardian-machine-lifecycle guardian-pod-pool-gate guardian-spot-status guardian-spot-stepdown guardian-spot-watch guardian-spot-workers
  guardian-survival guardian-vm-autoscale guardian-vm-lease hand-converge hand-model-enforce hand-pool homeostasis-outer-guardian host-readiness
  host-registry-reconcile ios-build-check hq-backup-chain-full hq-backup-chain-incr hq-backup-chain-status hq-backup-chain-tail hq-restore-trial hq-standby hq-standby-drill
  knowhow-harvest kpi-capacity-autoscale latest-refresh mac-helper-check member-signup-digest members-watch ops-dash-snapshot-1209 ops-script-census plugin-scout
  pregate-receipt-collect rail-watch receipt-ledger-rollup repo-pack-maint res-patrol res-planner resource-ledger-compact signal-judge signal-tick
  spot-checkpoint stage-slots vm-roster world-guide-refresh world-sweep`.trim().split(/\s+/);
const REFUSED = ['auth-capability-restore', 'browser-device-daily'];
const groups = loadRunTimeoutPolicy().startRate!.groups!;
const row = (graphId: string) => ({ graphId, owner: 'OP', supervisor: 'guardian' });
const decl = (graphId: string, over: Partial<TriggerDecl> = {}): TriggerDecl => ({ file: `graphs/triggers/${graphId}.yaml`, ...row(graphId), cron: '*/5 * * * *',
  timeZone: 'UTC', goal: { kind: 'file-mtime', path: `{stateRoot}/${graphId}` }, goalDeadlineMin: 20, maxAttempts: 1, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 20, ...over });

function counts(g: Parameters<typeof sizeGroupOf>[0]): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of ROSTER) out.set(sizeGroupOf(g, row(id)), (out.get(sizeGroupOf(g, row(id))) ?? 0) + 1);
  return out;
}

test('without the lists the real roster is one group far over the limit; with them every list fits with room to grow', () => {
  expect([...counts({ subgroups: {} })]).toEqual([['GUARDIAN', ROSTER.length]]);
  expect(ROSTER.length).toBeGreaterThan(groups.sizeWarn * 3);
  const split = counts(groups);
  for (const [name, n] of split) expect([name, n, n <= groups.sizeWarn * 0.9]).toEqual([name, n, true]);
  expect(split.size).toBe(6); // not-policy: five lists plus GUARDIAN itself
});

test('the two refused triggers register on the full roster, and a list that is really full still refuses', () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-split-'));
  const db = openTriggerRegistry(root);
  try {
    for (const id of [...ROSTER, ...REFUSED]) registerTrigger(db, decl(id));
    const live = listTriggers(db).filter(r => r.stage !== 'retired').map(r => r.graphId);
    expect(REFUSED.filter(id => !live.includes(id))).toEqual([]);
    expect(triggerGroupSummary(listTriggers(db), groups).filter(g => g.oversized)).toEqual([]);
    const fill = () => { for (let i = 0; i <= groups.sizeWarn; i++) registerTrigger(db, decl(`cron-tmp-gc-extra-${i}`)); };
    expect(fill).toThrow(/^TriggerGroupFull: GUARDIAN\/hygiene exceeds/);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a split changes no start budget: every list draws from the supervisor, and a declared group is left alone', () => {
  expect(new Set(ROSTER.map(id => triggerGroupOf(row(id))))).toEqual(new Set(['GUARDIAN']));
  for (const g of triggerGroupSummary(ROSTER.map(id => ({ ...row(id), stage: 'live', lastStatus: null })), groups)) expect(g.budget).toBe(groupBudgetOf(groups, 'GUARDIAN'));
  expect(sizeGroupOf(groups, { ...row('cron-tmp-gc-x'), group: 'GUARDIAN/world' })).toBe('GUARDIAN/world');
  expect(sizeGroupOf(groups, { graphId: 'cron-tmp-gc-x', owner: 'TC' })).toBe('TC');
});
