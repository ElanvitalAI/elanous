// FAIL-STRUCT-21382A6914FC3934EF8D-426 — Train composition size defers are counted as waits, not unclassified refusals
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import type { AuditRow } from '../../../kit/landing-audit/index.js';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { managerLedgerTick, type ManagerDoors } from '../../../land-graph/train/manager-act.js';
import { refusalWindow } from '../../../land-graph/train/refusals.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T05:00:00Z');
const PRS = [48838, 48856, 48873, 49043, 49067, 49072, 49105, 49278, 49304, 49359, 49392, 49400] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-21382A6914FC3934EF8D-426',
    title: 'Train composition size defers are counted as waits, not unclassified refusals',
    async run(ctx) {
      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      try {
        const lg = join(ctx.universeRoot, 'land-graph');
        mkdirSync(lg, { recursive: true });
        writeFileSync(join(lg, 'ledger.jsonl'), '');
        writeFileSync(join(lg, 'train.jsonl'), '');

        // Inject 78 repeated `size` defers across 12 PRs (matching the tracked failure evidence).
        const rows: object[] = [];
        for (let i = 0; i < 78; i++) {
          const pr = PRS[i % PRS.length]!;
          const minAgo = 45 - Math.floor((i * 40) / 78);
          const at = new Date(NOW - minAgo * 60_000).toISOString();
          const why = i % 5 === 0 ? 'settled-reorder push-back; train composition: size' : 'train composition: size';
          rows.push({ at, event: 'train.intake-skip', skipped: [{ pr, kind: 'defer', reason: 'size', why }] });
        }
        appendFileSync(join(lg, 'train.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''));

        const doorCalls: string[] = [];
        const doors: ManagerDoors = {
          async execute(task) {
            doorCalls.push(`execute:${task.door}:${task.reason}`);
            return 'recorded';
          },
          escalate(key, to) {
            doorCalls.push(`escalate:${key}:${to}`);
            return 'recorded';
          },
        };

        const tick = await managerLedgerTick(ctx.universeRoot, new Date(NOW), doors);
        const auditMail: string[][] = [];
        const audit = runAudit({
          stateRoot: ctx.universeRoot,
          nowMs: NOW,
          branchOf: () => null,
          run: argv => {
            auditMail.push([...argv]);
            return { rc: 0, out: '' };
          },
        }) as AuditRow;

        // Edge E1: with waits classification disabled, the same input reproduces the `size` refusal spike (78x / 12 PRs).
        const policyTable = parseTrainSituations(readFileSync(join(policiesDir(), '../land/train-situations.yaml'), 'utf8')).refusals!;
        const withoutWaits = refusalWindow(
          rows as Record<string, unknown>[],
          NOW - policyTable.windowMin * 60_000,
          NOW + 1,
          { ...policyTable, waits: undefined },
        );

        const observed = {
          tickCounts: tick.counts,
          tickDecisions: tick.decisions,
          tickWaits: tick.waits,
          doorCalls,
          auditTotal: audit.total,
          auditTop: audit.top,
          auditFirst: audit.first,
          auditWaits: audit.waits,
          auditMailCount: auditMail.length,
          disabledTopCode: withoutWaits.top[0]?.code ?? null,
          disabledTopCount: withoutWaits.top[0]?.count ?? 0,
          disabledTopPrs: withoutWaits.top[0]?.prs ?? 0,
        };
        const expected = {
          tickCounts: [],
          tickDecisions: [],
          tickWaits: [{ id: 'train-queue', owner: 'TRAIN-MANAGER', count: 12, oldest: { pr: 48838, head: '', min: 45 }, target_min: 60, over: 0 }],
          doorCalls: [],
          auditTotal: 0,
          auditTop: [],
          auditFirst: null,
          auditWaits: [{ id: 'train-queue', owner: 'TRAIN-MANAGER', count: 12, oldest: { pr: 48838, head: '', min: 45 }, target_min: 60, over: 0 }],
          auditMailCount: 0,
          disabledTopCode: 'size',
          disabledTopCount: 78,
          disabledTopPrs: 12,
        };

        ctx.recorder.event('fail-struct-21382a6914fc3934ef8d-426', observed);
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });

        if (JSON.stringify(observed) !== JSON.stringify(expected)) {
          return simWorldFailure(
            `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`,
            'size defer regression check failed',
          );
        }
        return { ok: true };
      } finally {
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
      }
    },
  },
];
