import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadOpsRegistry } from '../../../kit/ops-values/reader.js';
import { ruleFor } from '../../../kit/ops-values/index.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { loadOpsWorkPolicy } from '../../../kit/ops-work/index.js';
import { loadCouncil } from '../../../kit/pipeline-council/node.js';
import { elsLoopTabTitle } from '../../../loop-agent/organ-id.js';
import { loadLoopViewPolicy, loopElsRows } from '../../../loop-agent/v3/loop-view.js';
import { readTriggerDecl, shippedTriggerFiles } from '../../../loops/trigger-declaration.js';
import { listLiveTriggers, openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { canonicalMessageAddress, MsgStore } from '../../../msg/msg-store.js';

const repo = resolve(import.meta.dir, '../../../..');
const titles = ['⭐ TC', 'SUPPLY', 'DISPATCH', 'FLEET', 'GATE', 'REVIEW', 'LAND', 'RECOVERY', 'RELEASE'];
const councilTitles = [...titles, '⭐ GUARDIAN'];
const temp = () => mkdtempSync(join(tmpdir(), 'tc-leads-'));

test('legacy mail and ledger actors converge on the same owner', () => {
  const root = temp();
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const aliases = loadOpsWorkPolicy().step.actorAliases;
    for (const [owner, names] of Object.entries({
      'RUN-DOCTOR': ['PR', 'PR-LEAD'], 'REVIEW-LOOP': ['JUDGE', 'JUDGE-BUTLER'],
      'RELEASE-ROCKET': ['RAIL', 'RAIL-CANARY'], TC: ['BOTTLENECK-DOCTOR'],
    })) for (const name of names) {
      const row = store.post({ from: 'DSP', to: name, kind: 'question', body: 'probe ' + name });
      expect(store.list(owner)).toContainEqual(expect.objectContaining({ id: row.id, to: owner }));
      expect(aliases[name]).toBe(owner);
      expect(canonicalMessageAddress('loop:' + name.toLowerCase())).toBe(owner);
    }
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('els TC has exactly nine views', () => {
  const root = temp();
  try {
    const rows = loopElsRows({ cardsRoot: join(repo, 'graphs/loop-agents'), stateRoot: root,
      now: new Date(), policy: loadLoopViewPolicy(), listing: { workspaces: [{ name: 'TC' }] } });
    expect(rows.filter(r => r.workspace === 'TC').map(r => elsLoopTabTitle(r.address)).sort()).toEqual([...titles].sort());
    expect(rows.some(r => r.agent === 'bottleneck-doctor')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('council prescriptions name the responsible leads', () => {
  const { policy, owners } = loadCouncil();
  for (const s of policy.signals) expect(councilTitles).toContain(elsLoopTabTitle(owners[s.domain]!));
  const guardianSignals = ['served_nexus', 'memory_floor'];
  expect(policy.signals.filter(s => guardianSignals.includes(s.id)).map(s => s.id).sort()).toEqual(['memory_floor', 'served_nexus']);
  for (const s of policy.signals) {
    if (guardianSignals.includes(s.id)) expect(owners[s.domain]).toBe('GUARDIAN');
    else expect(councilTitles).toContain(elsLoopTabTitle(owners[s.domain]!));
  }
  expect(owners).toMatchObject({ 'PR 재고': 'TC', '손 정지': 'RUN-DOCTOR', '판정': 'REVIEW-LOOP',
    '리뷰': 'REVIEW-LOOP', 'rail-install': 'RELEASE-ROCKET', '병목 진단': 'TC' });
});

test('stage meter registration retires an installed doctor and fresh installs cannot register it', () => {
  const root = temp();
  const db = openTriggerRegistry(root, repo);
  try {
    const meter = readTriggerDecl('graphs/triggers/stage-meter.yaml', repo);
    registerTrigger(db, { ...meter, graphId: 'bottleneck-doctor', absorbs: [] });
    expect(registerTrigger(db, meter).retired).toEqual(['bottleneck-doctor']);
    expect(listLiveTriggers(db).map(r => r.graphId)).toEqual(['stage-meter']);
    expect(shippedTriggerFiles(repo).some(f => f.endsWith('bottleneck-doctor.yaml'))).toBe(false);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('ops-value edits and stage KPIs name the same leads as the council', () => {
  const registry = loadOpsRegistry().reg!;
  const stages = loadLiaisonMap()!.kpiTree.stages;
  for (const [stageOwner, kpi, ruleOwner, keys] of [
    ['TC', 'open_pr_inventory', 'RUN-DOCTOR', ['pr-aging.yaml#triage.lead_batch_size', 'pr-aging.yaml#triage.room_max_age_min', 'land-train.yaml#intake.repair_workers']],
    ['REVIEW-LOOP', 'greens_per_hour', 'REVIEW-LOOP', ['judge-butler-shards.yaml#k_max', 'judge-butler-shards.yaml#cells_per_shard']],
    ['RELEASE-ROCKET', 'ops_install_lag_min', 'RELEASE-ROCKET', ['rail-on-landing.yaml#spacing_min', 'stage-capacity.yaml#board.rail_installs_per_hour']],
  ] as const) {
    expect(stages.find(s => s.kpi === kpi)?.owner).toBe(stageOwner);
    for (const key of keys) expect(ruleFor(registry, key)?.owner).toBe(ruleOwner);
  }
});

test('council signal owners remain visible in the council title set', () => {
  const { policy, owners } = loadCouncil();
  const expectedTitles = ['⭐ TC', 'SUPPLY', 'DISPATCH', 'FLEET', 'GATE', 'REVIEW', 'LAND', 'RECOVERY', 'RELEASE', '⭐ GUARDIAN'];
  for (const signal of policy.signals) expect(expectedTitles).toContain(elsLoopTabTitle(owners[signal.domain]!));
});
