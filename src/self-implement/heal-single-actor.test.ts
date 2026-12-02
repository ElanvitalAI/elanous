import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGraphTemplateYaml } from './graph-yaml.js';
import {
  HEAL_LOOP_REF,
  buildRunSupervisorAskRepair,
  executeHealSingleActor,
  isHealLoopFinalActorSubject,
  prescribeStopAutohealL0Node,
} from './heal-single-actor.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

describe('HEAL-SINGLE-ACTOR (S4 heal-loop sole final actor for run:*/loop:*, stop-autoheal L0 node, run-supervisor ask-repair)', () => {
  test('graphs/heal/heal-loop.yaml binds loop:heal-loop@1 as primary supervisor', () => {
    const path = resolve(REPO_ROOT, 'graphs/heal/heal-loop.yaml');
    const parsed = parseGraphTemplateYaml(readFileSync(path, 'utf8'), path);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template?.supervisors?.[0]?.ref).toBe(HEAL_LOOP_REF);
    expect(parsed.template?.supervisors?.[0]?.role).toBe('primary');
  });

  test('stop-autoheal L0 node prescribes purely and run-supervisor delegates via ask-repair', () => {
    const p1 = prescribeStopAutohealL0Node('env-unrelated');
    expect(p1.node).toBe('L0-prescribe');
    expect(p1.executedBy).toBe(HEAL_LOOP_REF);
    expect(p1.prescriptionOnly).toBe(true);
    expect(p1.action).toBe('clean-workspace-regate');

    expect(prescribeStopAutohealL0Node('main-sync').action).toBe('rebase-regate');
    expect(prescribeStopAutohealL0Node('scope-escape').action).toBe('needs-owner');

    expect(() =>
      buildRunSupervisorAskRepair({
        subjectId: 'run-1',
        stopClass: 'main-sync',
        verdict: 'merge conflict detected',
        signalRef: 'run.failed:run-1:main-sync',
        evidenceRefs: [],
      }),
    ).toThrow('evidenceRef');

    const req = buildRunSupervisorAskRepair({
      reqId: 'req-sup-1',
      subjectId: 'run-1',
      stopClass: 'main-sync',
      verdict: 'merge conflict detected',
      signalRef: 'run.failed:run-1:main-sync',
      evidenceRefs: ['logs/run-1.jsonl'],
    });
    expect(req.kind).toBe('ask-repair');
    expect(req.from).toBe('loop:run-supervisor@1');
    expect(req.to).toBe(HEAL_LOOP_REF);
    expect(req.prescription.action).toBe('rebase-regate');
  });

  test('executeHealSingleActor enforces run:*/loop:* sole ownership and fences execution under heal-loop claim', async () => {
    expect(isHealLoopFinalActorSubject('run:si-101')).toBe(true);
    expect(isHealLoopFinalActorSubject('loop:nightly')).toBe(true);
    expect(isHealLoopFinalActorSubject('release:0.4.12')).toBe(false);

    const root = mkdtempSync(join(tmpdir(), 'heal-single-actor-'));
    const ran: string[] = [];
    try {
      const refusedRelease = await executeHealSingleActor({
        subjectKey: 'release:0.4.12',
        incidentId: 'inc-rel-0412',
        stopClass: 'env-unrelated',
        stateRoot: root,
        executeRepair: () => {
          ran.push('should-not-run');
          return 'bad';
        },
      });
      expect(refusedRelease.accepted).toBe(false);
      expect(refusedRelease.reason).toContain("outside heal-loop 'run:*'/'loop:*'");
      expect(ran).toHaveLength(0);

      const first = await executeHealSingleActor({
        subjectKey: 'run:si-101',
        incidentId: 'inc-si-101',
        stopClass: 'env-unrelated',
        stateRoot: root,
        now: () => Date.parse('2026-12-02T05:00:00.000Z'),
        executeRepair: (p, claim) => {
          ran.push(`${claim.ownerLoopRef}:${p.action}`);
          return 'receipt-si-101';
        },
      });
      expect(first.accepted).toBe(true);
      expect(first.receipt).toBe('receipt-si-101');
      expect(ran).toEqual(['loop:heal-loop@1:clean-workspace-regate']);

      // Completed claim denies duplicate execution for the same incident.
      const dup = await executeHealSingleActor({
        subjectKey: 'run:si-101',
        incidentId: 'inc-si-101',
        stopClass: 'env-unrelated',
        stateRoot: root,
        now: () => Date.parse('2026-12-02T05:01:00.000Z'),
        executeRepair: () => 'dup',
      });
      expect(dup.accepted).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
