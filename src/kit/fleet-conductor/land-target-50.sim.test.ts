// LAND-TARGET-50 (CEO 12-06 12:1x «착지 30/h → 50/h 가속» · CEO 12-07 00:0x «밤새 시간당 50 착지») — the one target file says 50 and every
// reader follows it: at 40 lands/h (12-07 night 38–41/h) the conductor sees a deficit and still asks for goals (06:25 it read
// «want 0 · deficit 0» against the stale 20), the capacity ask fires when no host is free, and the agent.yaml KPI floors that
// mirror the target ($targets.lands_per_hour) compile to the same number — no literal copy left behind.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { capacityAskOf, featureWant, goalsWanted } from './index.js';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import { liveThroughputTargets, throughputTargetsPath } from '../stage-slots/live.js';
import { lintAgentDir, standingThroughputTarget } from '../../loop-agent/v3/agent-yaml.js';

const policy = loadFleetConductorPolicy();
const ROOT = join(import.meta.dir, '..', '..', '..');
// the standing file value (an explicit path skips an open OP phase)
const target = liveThroughputTargets(throughputTargetsPath(ROOT)).landsPerHour;
// two free hand hosts, each with the unmeasured batch's worth of slots (room = Σ host batch slots)
const twoHosts = [policy.placement.batchGoalsUnmeasured, policy.placement.batchGoalsUnmeasured];

describe('LAND-TARGET-50: the land target is 50/h and the conductor pushes below it', () => {
  test('throughput-targets.yaml lands_per_hour = 50 (CEO 12-07 «시간당 50 착지»)', () => {
    expect(target).toBe(50); // 출처: graphs/policies/throughput-targets.yaml (CEO 12-06 12:1x · 12-07 00:0x)
  });

  test('landed/h 40 < 50 → deficit 10 · want > 0 · feature cells read · spot ask when no free host', () => {
    const cap = goalsWanted({ hostSlots: twoHosts, queued: 0, landsLastHour: 40, landTarget: target }, policy);
    expect(cap.deficit).toBe(10);
    expect(cap.want).toBe(Math.min(cap.room, policy.board.goalsPerTickMax));
    expect(featureWant({ hostSlots: twoHosts, queuedFeatures: 0 }, policy)).toBe(Math.min(policy.board.goalsPerTickMax, Math.ceil(policy.mix.featureShare * policy.placement.batchGoalsUnmeasured * 2)));
    expect(cap.want).not.toBe(0); // 06:25 read «want 0»
    expect(capacityAskOf({ deficit: cap.deficit, freeHosts: 0, waiting: 5, hostSlots: [] }, policy, new Date('2026-12-07T06:25:00Z'))).not.toBeNull();
  });

  test('over the target the free room is still filled, new board cells included (12-24 06:00: 70/h wrote 3 goals into 22 slots) · no spot ask', () => {
    const old = goalsWanted({ hostSlots: twoHosts, queued: 0, landsLastHour: 40, landTarget: 20 }, policy);
    expect(old.deficit).toBe(0);
    expect(old.want).toBe(Math.min(old.room, policy.board.goalsPerTickMax));
    expect(featureWant({ hostSlots: twoHosts, queuedFeatures: 0 }, policy)).not.toBe(0);
    expect(capacityAskOf({ deficit: old.deficit, freeHosts: 0, waiting: 5, hostSlots: [] }, policy, new Date())).toBeNull();
  });

  test('agent.yaml KPI floors mirror the file through $targets.lands_per_hour (one source)', () => {
    expect(standingThroughputTarget('lands_per_hour')).toBe(target);
    expect(standingThroughputTarget('no_such_key')).toBeNull();
    for (const [id, key] of [['train-manager', 'lands_per_hour_min'], ['brd', 'ready_to_claim_per_hour_min']] as const) {
      const r = lintAgentDir(join(ROOT, 'graphs', 'loop-agents', id));
      expect(r.errors).toEqual([]);
      expect(r.compiled!.policies[key]).toBe(target);
    }
  });
});
