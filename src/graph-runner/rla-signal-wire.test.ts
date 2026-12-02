import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { gateAutohealAsRlaRecipe } from '../../scripts/release-loop/gate-autoheal.js';
import {
  RLA_LOOP_REF,
  RLA_WIRED_SIGNALS,
  dispatchRlaGateAutoheal,
  emitRlaSignal,
  isRlaFinalActorSubject,
} from './rla-signal-wire.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

describe('RLA-SIGNAL-WIRE (gate.failed / release.incident / run.failed + gate-autoheal recipe + release:* sole actor)', () => {
  test('graphs/release/rla/loop.yaml declares gate.failed, release.incident, and run.failed triggers', () => {
    const raw = readFileSync(resolve(REPO_ROOT, 'graphs/release/rla/loop.yaml'), 'utf8');
    const doc = parseYaml(raw) as { triggers?: { events?: string[] }; supervisor?: { signals?: Array<{ signal: string; actor: string }> } };
    expect(doc.triggers?.events).toContain('gate.failed');
    expect(doc.triggers?.events).toContain('release.incident');
    expect(doc.triggers?.events).toContain('run.failed');
    expect(doc.supervisor?.signals?.some((s) => s.signal === 'gate.failed' && s.actor === 'final')).toBe(true);
    expect(RLA_WIRED_SIGNALS).toEqual(['gate.failed', 'release.incident', 'run.failed']);
  });

  test('emitRlaSignal emits all 3 signals to supervision ledger and signal.<type> log category', () => {
    const root = mkdtempSync(join(tmpdir(), 'rla-signal-emit-'));
    const categories: string[] = [];
    const off = debug.registerSink({
      name: 'rla-signal-wire-test',
      emit: (entry) => {
        if (entry.category.startsWith('signal.')) categories.push(entry.category);
      },
    });
    try {
      for (const type of RLA_WIRED_SIGNALS) {
        const rec = emitRlaSignal(
          {
            type,
            releaseId: '0.4.12',
            severity: 'red',
            evidenceRef: `release/0.4.12/${type}.log`,
            at: '2026-12-02T03:00:00.000Z',
          },
          { stateRoot: root },
        );
        expect(rec.schema).toBe('sig/v1');
        expect(rec.finalActor).toBe(RLA_LOOP_REF);
      }
      const ledger = readFileSync(join(root, 'supervision', 'signals', '2026-12-02.jsonl'), 'utf8')
        .trim()
        .split('\n');
      expect(ledger).toHaveLength(3);
      expect(categories).toEqual(['signal.gate.failed', 'signal.release.incident', 'signal.run.failed']);
    } finally {
      off();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('gateAutohealAsRlaRecipe computes prescription only and dispatchRlaGateAutoheal enforces release:* ownership', async () => {
    const recipe = gateAutohealAsRlaRecipe({
      cause: 'shard-pod-death',
      signature: 'shard-2-evicted',
      shardElapsedMs: 1000,
      overallElapsedMs: 2000,
    });
    expect(recipe.recipe).toBe('gate-autoheal');
    expect(recipe.executedBy).toBe(RLA_LOOP_REF);
    expect(recipe.prescriptionOnly).toBe(true);
    expect(recipe.decision.action).toBe('reroute-shard');

    expect(isRlaFinalActorSubject('release:0.4.12')).toBe(true);
    expect(isRlaFinalActorSubject('run:harness-42')).toBe(false);
    expect(isRlaFinalActorSubject('loop:heal-loop')).toBe(false);

    const root = mkdtempSync(join(tmpdir(), 'rla-signal-dispatch-'));
    const executed: string[] = [];
    try {
      const refused = await dispatchRlaGateAutoheal({
        subjectKey: 'run:harness-42',
        incidentId: 'inc-harness-42',
        autoheal: {
          cause: 'timeout',
          signature: 'sig-1',
          shardElapsedMs: 1000,
          overallElapsedMs: 1000,
        },
        evidenceRef: 'logs/harness-42.log',
        stateRoot: root,
        executePrescription: () => { executed.push('should-not-run'); },
      });
      expect(refused.accepted).toBe(false);
      expect(refused.reason).toContain("outside RLA 'release:*'");
      expect(executed).toHaveLength(0);

      const accepted = await dispatchRlaGateAutoheal({
        subjectKey: 'release:0.4.12',
        incidentId: 'inc-release-0412',
        autoheal: {
          cause: 'shard-pod-death',
          signature: 'shard-2-evicted',
          shardElapsedMs: 1000,
          overallElapsedMs: 2000,
        },
        evidenceRef: 'gate/shard-2.log',
        stateRoot: root,
        now: () => Date.parse('2026-12-02T04:00:00.000Z'),
        executePrescription: (r, claim) => {
          executed.push(`${claim.ownerLoopRef}:${r.decision.action}`);
        },
      });
      expect(accepted.accepted).toBe(true);
      expect(accepted.signal?.type).toBe('gate.failed');
      expect(executed).toEqual(['loop:rla@1:reroute-shard']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
