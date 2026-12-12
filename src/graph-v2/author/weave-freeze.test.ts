/**
 * WEAVE-FREEZE-APPEND engine sim (ops-synthetic): seeds × random append chains (with replays) → fold → freeze → person
 * apply. Invariants: one node per unique node-added eventId · proposal passes the apply checks ⊕ scope lock · the new
 * active version is exactly the run-local version · one ledger row per freeze with promoted_from · non-person refused.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getActiveGraphVersion, loadGraphPublishPolicy } from '../../graph-runner/graph-publish.js';
import { graphV2VersionHash, readCanvasApplyHistory } from './apply-history.js';
import { applyFreeze, chooseFreeze, runLocalWeave, type WeaveAppendEvent } from './weave-freeze.js';
import { freezeWeave, insertEvents } from './weave-freeze.fixture.js';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('seeds × random append chains with replays → only a person freezes, exactly the run-local version', () => {
  const SEEDS = 20;
  const policy = loadGraphPublishPolicy();
  let sims = 0; let passed = 0; let replays = 0; let appendedNodes = 0;
  const failures: string[] = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = rng(seed);
    const runId = `run-${seed}`;
    // A chain fetch → [n1 → n2 → …] → summarize built by consecutive inserts right after `fetch`'s successor.
    const count = 1 + Math.floor(r() * 3);
    let events: WeaveAppendEvent[] = [];
    let after = 'fetch';
    for (let i = 0; i < count; i++) {
      const node = `adapt-${seed}-${i}`;
      events = events.concat(insertEvents(runId, node, after, 'summarize'));
      after = node;
    }
    const replayed = events.filter(() => r() < 0.3);
    replays += replayed.length;
    const delivered = [...events, ...replayed];
    const root = mkdtempSync(join(tmpdir(), `freeze-sim-${seed}-`));
    sims++;
    try {
      const local = runLocalWeave(freezeWeave, runId, delivered);
      const nodes = (parse(local.runLocalYaml) as { nodes: { id: string }[] }).nodes.map((n) => n.id);
      appendedNodes += nodes.length - 3;
      const proposal = chooseFreeze(local);
      const refusedNonPerson = applyFreeze(local, proposal, { kind: r() < 0.5 ? 'supervisor' : 'elan', id: 'x' }, 'sim', { root });
      const applied = applyFreeze(local, proposal, { kind: 'person', id: 'owner' }, `sim ${seed}`, { root });
      const rows = readCanvasApplyHistory('digest', { root });
      const runLocalHash = graphV2VersionHash(local.runLocalYaml, 'digest');
      const ok = local.refused.length === 0
        && local.alreadyAppended.length === replayed.length
        && nodes.length === 3 + count && new Set(nodes).size === nodes.length
        && proposal.applicable
        && !refusedNonPerson.ok && refusedNonPerson.error === 'person_only'
        && applied.ok && runLocalHash.ok && applied.apply.hash === runLocalHash.hash
        && getActiveGraphVersion('digest', root, policy)?.activeVersion === runLocalHash.hash
        && rows.length === 1 && rows[0]!.why.endsWith(`promoted_from: [${runId}]`);
      if (ok) passed++; else failures.push(`seed ${seed}: refused=${JSON.stringify(local.refused)} issues=${JSON.stringify(proposal.issues).slice(0, 200)}`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  console.log(`[WEAVE-FREEZE-APPEND SIM] seeds=${SEEDS} sims=${sims} passed=${passed} appendedNodes=${appendedNodes} replays=${replays}`);
  expect(failures).toEqual([]);
  expect(passed).toBe(sims);
}, 120_000);
