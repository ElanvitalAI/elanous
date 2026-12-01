import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  loadPredAbConsumers,
  retirePredAbConsumers,
  stripCrontabConsumerLines,
  type PredAbRetireReceipt,
} from './pred-ab-consumers-retire.js';
import { evaluatePredicate, type ConditionProbes } from './trigger-conditions.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl } from './trigger-registry.js';

const REPO = resolve(import.meta.dir, '../..');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('PRED-AB-CONSUMERS-RETIRE', () => {
  test('all 4 replacement trigger YAMLs parse, register in trigger-registry (eln loop trigger list), and pair with guardian supervises:', () => {
    const root = mkdtempSync(join(tmpdir(), 'pred-ab-reg-'));
    dirs.push(root);
    const db = openTriggerRegistry(root);
    try {
      const guardianYaml = parseYaml(readFileSync(join(REPO, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')) as {
        supervises?: Array<{ graph?: string }>;
      };
      const supervisedGraphs = new Set((guardianYaml.supervises ?? []).map(s => s.graph));

      for (const spec of loadPredAbConsumers(REPO)) {
        const decl = readTriggerDecl(join(REPO, spec.triggerFile), REPO);
        expect(decl.graphId).toBe(spec.graphId);
        expect(decl.condition?.predicate.kind).toBe(spec.predicateKind);
        expect(supervisedGraphs.has(spec.graphId)).toBe(true);
      }

      const report = retirePredAbConsumers({
        repoRoot: REPO,
        stateRoot: root,
        seatStateRoot: join(root, 'seat-state'),
        db,
        now: new Date('2026-12-01T04:00:00.000Z'),
        retireLegacy: (spec) => ({ rc: 0, removedCount: 1, detail: `retired ${spec.legacySurface}:${spec.id}` }),
      });

      expect(report.ok).toBe(true);
      expect(report.registeredTriggerIds).toEqual([
        'loop-status-notify-absent',
        'feed-sync-absent',
        'queue-mirror-mismatch',
        'hq-input-sync-mismatch',
      ]);
      const rows = listTriggers(db);
      expect(rows.map(r => r.graphId).sort()).toEqual([
        'feed-sync-absent',
        'hq-input-sync-mismatch',
        'loop-status-notify-absent',
        'queue-mirror-mismatch',
      ]);
      expect(existsSync(report.receiptPath)).toBe(true);
      const persisted = readFileSync(report.receiptPath, 'utf8').trim().split('\n').map(l => JSON.parse(l) as PredAbRetireReceipt);
      expect(persisted).toHaveLength(4);
      expect(persisted.every(r => r.retireRc === 0 && r.ok && existsSync(r.cutoverMarkerPath))).toBe(true);
    } finally {
      db.close();
    }
  });

  test('absent and mismatch predicates fire on stale/drifted state and stay quiet on fresh/aligned state', async () => {
    const now = new Date('2026-12-01T04:30:00.000Z');
    const freshMs = Date.parse('2026-12-01T04:28:00.000Z');
    const staleMs = Date.parse('2026-12-01T04:00:00.000Z');

    const makeProbes = (overrides: Partial<ConditionProbes>): ConditionProbes => ({
      now: () => now,
      watch: async () => null,
      mtimeMs: () => freshMs,
      readJson: () => null,
      readLines: () => [],
      cells: async () => [],
      idleSeats: async () => [],
      landedCount: async () => 0,
      handsUpCount: async () => 0,
      publishedVersions: async () => [],
      installedVersion: async () => null,
      ...overrides,
    });

    // 1. absent triggers (loop-status-notify-absent & feed-sync-absent)
    for (const graphId of ['loop-status-notify-absent', 'feed-sync-absent'] as const) {
      const decl = readTriggerDecl(join(REPO, `graphs/triggers/${graphId}.yaml`), REPO);
      const pred = decl.condition!.predicate;
      let mtimeVal = freshMs;
      const probes = makeProbes({ mtimeMs: () => mtimeVal });
      const quiet = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '2026-12-01T03:00:00.000Z' });
      expect(quiet.met).toBe(false);

      mtimeVal = staleMs;
      const fired = await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '2026-12-01T03:00:00.000Z' });
      expect(fired.met).toBe(true);
    }

    // 2. mismatch triggers (queue-mirror-mismatch & hq-input-sync-mismatch) require 3 consecutive mismatches.
    for (const [graphId, field] of [['queue-mirror-mismatch', 'count'], ['hq-input-sync-mismatch', 'rev']] as const) {
      const decl = readTriggerDecl(join(REPO, `graphs/triggers/${graphId}.yaml`), REPO);
      const pred = decl.condition!.predicate;
      const memo: Record<string, unknown> = {};
      let sourceVal = 10;
      let mirrorVal = 10;
      const probes = makeProbes({
        readJson: (path) => path.includes('source') ? { [field]: sourceVal } : { [field]: mirrorVal },
      });
      expect((await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo })).met).toBe(false);
      sourceVal = 12;
      expect((await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo })).met).toBe(false);
      expect((await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo })).met).toBe(false);
      expect((await evaluatePredicate(pred, probes, { expand: s => s, sinceIso: '', memo })).met).toBe(true);
    }
  });

  test('crontab & launchd retirement removes all 4 legacy consumers cleanly and fails closed on non-zero retire rc', () => {
    const root = mkdtempSync(join(tmpdir(), 'pred-ab-retire-'));
    dirs.push(root);
    const db = openTriggerRegistry(root);
    try {
      const launchdDir = join(root, 'LaunchAgents');
      mkdirSync(launchdDir, { recursive: true });
      writeFileSync(join(launchdDir, 'com.elanous.queue-mirror.plist'), '<plist/>', 'utf8');
      writeFileSync(join(launchdDir, 'com.elanous.hq-input-sync.plist'), '<plist/>', 'utf8');

      let crontab = [
        '*/5 * * * * /bin/hq-fence cron "eln loop status --all --notify --json" # LOOP-CHECK1',
        '3,13,23,33,43,53 * * * * /bin/hq-fence cron "python3 feed-sync-1112.py" # RES-FEED-SYNC',
        '*/2 * * * * /bin/hq-fence cron "eln loop trigger tick" # KEEP-TRIGGER-TICK',
      ].join('\n');

      const report = retirePredAbConsumers({
        repoRoot: REPO,
        stateRoot: root,
        seatStateRoot: join(root, 'seat-state'),
        db,
        retireLegacy: (spec) => {
          if (spec.legacySurface === 'cron') {
            const stripped = stripCrontabConsumerLines(crontab, spec);
            crontab = stripped.nextCrontab;
            return { rc: 0, removedCount: stripped.removedLines.length, detail: 'crontab stripped' };
          }
          const plist = join(launchdDir, `com.elanous.${spec.id}.plist`);
          if (existsSync(plist)) rmSync(plist);
          return { rc: 0, removedCount: 1, detail: 'launchd unloaded' };
        },
      });

      expect(report.ok).toBe(true);
      expect(crontab).not.toContain('loop status --all --notify');
      expect(crontab).not.toContain('feed-sync-1112.py');
      expect(crontab).toContain('KEEP-TRIGGER-TICK');
      expect(existsSync(join(launchdDir, 'com.elanous.queue-mirror.plist'))).toBe(false);
      expect(existsSync(join(launchdDir, 'com.elanous.hq-input-sync.plist'))).toBe(false);

      // Fail-closed check: non-zero retire rc marks report.ok = false and records exact rc in receipt.
      const failReport = retirePredAbConsumers({
        repoRoot: REPO,
        stateRoot: join(root, 'fail-case'),
        seatStateRoot: join(root, 'fail-seat'),
        db,
        retireLegacy: (spec) => spec.id === 'queue-mirror'
          ? { rc: 1, removedCount: 0, detail: 'launchctl bootout failed' }
          : { rc: 0, removedCount: 1, detail: 'ok' },
      });
      expect(failReport.ok).toBe(false);
      expect(failReport.receipts.find(r => r.consumerId === 'queue-mirror')).toMatchObject({ ok: false, retireRc: 1 });
    } finally {
      db.close();
    }
  });
});
