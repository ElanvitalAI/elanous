// SIM-WORLD supervisors · MEMORY-BACKFILL-CROWN (0.4.6 P0):
// Verifies end-to-end crown directive backfill across OP/TC/UX/MK gap measurement,
// all 4 sources (context-bus, crown-bus, crown-directive-mail, claude-op-memory),
// deduplication, superseded marking («대체됨»), active-only pinning, isolated 5/5 recall,
// idempotent rerun, and MEMORY-BACKFILL.md ledger generation.
import { existsSync, mkdirSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadCrownDirectivePolicy,
  runCrownMemoryBackfill,
  type BackfillSourcesInput,
} from '../../../kit/crown-directive/index.js';
import {
  findSeatMemory,
  pinSeatMemory,
  readSeatMemoryIndex,
  saveSeatMemory,
  seatMemoryDir,
} from '../../../seat-memory/seat-memory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const utc = (day: number, hour: number, mm: number): Date => new Date(Date.UTC(2026, 11, day, hour, mm, 0));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MEMORY-BACKFILL-CROWN',
    title: 'MEMORY-BACKFILL-CROWN: measures OP/TC/UX/MK gaps, collects 4 sources, deduplicates, marks superseded, pins active only, passes isolated 5/5 recall, and writes MEMORY-BACKFILL.md',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, `state-s${ctx.seed}`);
      const memoryBase = join(stateRoot, 'elanous', 'memory');
      const now = utc(5, 12, ctx.seed);
      const activeUntil = utc(25, 0, 0).toISOString();
      const expiredUntil = utc(2, 0, 0).toISOString();

      const seedSeat = (seat: string, name: string, body: string, at: Date, pin = false): void => {
        const dir = seatMemoryDir(seat, memoryBase);
        mkdirSync(dir, { recursive: true });
        const saved = saveSeatMemory({ name, description: `${seat} prior ${name}`, type: 'feedback', body }, dir, seat, { origin: 'sim-seed', now: at });
        if (!saved.ok) throw new Error(`seed failed for ${seat}/${name}: ${saved.error}`);
        if (pin) pinSeatMemory(name, dir);
        const found = findSeatMemory(dir, name)!;
        utimesSync(join(dir, found.file), at, at);
      };

      seedSeat('OP', 'existing-dup-op', '원문: «Duplicate directive already stored in OP»', utc(3, 9, 0));
      seedSeat('OP', 'legacy-account-rule', '원문: «Legacy billing prohibition before YAML policy»', utc(3, 10, 0), true);
      seedSeat('TC', 'tc-prior', 'TC last note', utc(3, 8, 0));
      seedSeat('UX', 'ux-prior', 'UX last note', utc(2, 14, 0));
      seedSeat('MK', 'mk-prior', 'MK last note', utc(1, 11, 0));

      const sources: BackfillSourcesInput = {
        contextBus: [
          {
            sourceRef: `bus:decision:s${ctx.seed}:1`,
            slug: 'landing-diff-policy',
            quote: 'Landing receipts bind to PR own diff while rehearsal runs full gate',
            scope: 'landing diff policy rehearsal',
            recordedAt: utc(4, 8, 0).toISOString(),
            targetSeats: ['OP', 'TC', 'UX', 'MK'],
            expiresAt: activeUntil,
            pinCandidate: true,
            recallQuery: 'landing diff policy rehearsal',
          },
          {
            sourceRef: `bus:handoff:s${ctx.seed}:2`,
            slug: 'kits-and-ledgers',
            quote: 'Shared kits and durable ledgers replace scattered operations scripts',
            scope: 'kits and ledgers operations',
            recordedAt: utc(4, 9, 0).toISOString(),
            targetSeats: ['OP', 'TC'],
            expiresAt: activeUntil,
            pinCandidate: true,
            recallQuery: 'kits and ledgers operations',
          },
        ],
        crownBus: [
          {
            sourceRef: `crown-bus:s${ctx.seed}:3`,
            slug: 'voluntary-memory-write',
            quote: 'Voluntarily write important directives into seat memory and verify recall',
            scope: 'voluntary memory write recall',
            recordedAt: utc(4, 10, 0).toISOString(),
            targetSeats: ['ALL'],
            expiresAt: activeUntil,
            pinCandidate: true,
            recallQuery: 'voluntary memory write recall',
          },
          {
            sourceRef: `crown-bus:s${ctx.seed}:dup`,
            slug: 'dup-candidate',
            quote: 'Duplicate directive already stored in OP',
            scope: 'duplicate check',
            recordedAt: utc(4, 11, 0).toISOString(),
            targetSeats: ['OP'],
            expiresAt: activeUntil,
          },
          {
            sourceRef: `crown-bus:s${ctx.seed}:exp`,
            slug: 'expired-item',
            quote: 'Expired temporary directive',
            scope: 'expired item',
            recordedAt: utc(1, 5, 0).toISOString(),
            targetSeats: ['OP'],
            expiresAt: expiredUntil,
          },
        ],
        crownDirectiveMail: [
          {
            sourceRef: `mail:s${ctx.seed}:4`,
            slug: 'yaml-account-rotation',
            quote: 'Manage account rotation in policy YAML and supersede legacy billing rule',
            scope: 'yaml account rotation policy',
            recordedAt: utc(4, 12, 0).toISOString(),
            targetSeats: ['OP'],
            expiresAt: activeUntil,
            pinCandidate: true,
            supersedes: ['legacy-account-rule'],
            recallQuery: 'yaml account rotation policy',
          },
          {
            sourceRef: `mail:s${ctx.seed}:5`,
            slug: 'rail-two-hour-cadence',
            quote: 'Run rail every two hours and on demand when policy files change',
            scope: 'rail two hour cadence',
            recordedAt: utc(4, 13, 0).toISOString(),
            targetSeats: ['OP'],
            expiresAt: activeUntil,
            pinCandidate: false,
            recallQuery: 'rail two hour cadence',
          },
        ],
        claudeOpMemory: [
          {
            sourceRef: `claude-mem:s${ctx.seed}:6`,
            slug: 'guardian-health-metering',
            quote: 'Guardian owns fleet health, budget metering, and rotating maintenance windows',
            scope: 'guardian health metering maintenance',
            recordedAt: utc(4, 14, 0).toISOString(),
            targetSeats: ['OP'],
            expiresAt: activeUntil,
            pinCandidate: true,
            recallQuery: 'guardian health metering maintenance',
          },
        ],
      };

      const ledgerPath = join(ctx.universeRoot, 'seat-state', 'OP', 'evidence', '20261205', 'MEMORY-BACKFILL.md');
      const run = runCrownMemoryBackfill({
        stateRoot,
        memoryBase,
        sources,
        now,
        policy: loadCrownDirectivePolicy(),
        ledgerPath,
        sampleSize: 5,
        seed: 1000 + ctx.seed,
      });

      if (run.gaps.map((g) => g.seat).join(',') !== 'OP,TC,UX,MK') {
        return fail('gaps-seats', `seed ${ctx.seed}: unexpected gap seats ${run.gaps.map((g) => g.seat).join(',')}`);
      }
      if (run.recordedNames.length !== 6 || run.pinnedNames.length !== 5 || run.plan.duplicates.length !== 1 || run.plan.expiredCandidates.length !== 1) {
        return fail('plan-counts', `seed ${ctx.seed}: recorded=${run.recordedNames.length} pinned=${run.pinnedNames.length} dup=${run.plan.duplicates.length} exp=${run.plan.expiredCandidates.length}`);
      }
      if (JSON.stringify(run.supersededExistingNames) !== JSON.stringify(['legacy-account-rule'])) {
        return fail('superseded-missing', `seed ${ctx.seed}: superseded=${JSON.stringify(run.supersededExistingNames)}`);
      }
      const opDir = seatMemoryDir('OP', memoryBase);
      const oldCard = findSeatMemory(opDir, 'legacy-account-rule');
      if (!oldCard || !oldCard.description.includes('대체됨') || oldCard.pinned || readSeatMemoryIndex(opDir).includes('legacy-account-rule.md')) {
        return fail('superseded-state', `seed ${ctx.seed}: oldCard not properly marked superseded/unpinned`);
      }
      if (!run.recall.passed || run.recall.hits !== 5 || run.recall.sampled !== 5 || run.recall.supersededLeakCount !== 0) {
        return fail('recall-failed', `seed ${ctx.seed}: recall=${JSON.stringify(run.recall)}`);
      }
      if (!existsSync(ledgerPath) || !readFileSync(ledgerPath, 'utf8').includes('5/5 (PASS')) {
        return fail('ledger-missing', `seed ${ctx.seed}: ledger missing or missing 5/5 PASS`);
      }

      // Idempotent re-run (simulated restart) must write 0 new cards.
      const rerun = runCrownMemoryBackfill({
        stateRoot,
        memoryBase,
        sources,
        now,
        policy: loadCrownDirectivePolicy(),
      });
      if (rerun.recordedNames.length !== 0 || !rerun.rerunComparison.zeroDuplicates) {
        return fail('not-idempotent', `seed ${ctx.seed}: rerun wrote ${JSON.stringify(rerun.recordedNames)}`);
      }

      // Fault injection check: source read failure + card write failure in an isolated failRoot.
      const failRoot = join(ctx.universeRoot, `state-fault-s${ctx.seed}`);
      const failLedgerPath = join(ctx.universeRoot, 'seat-state', 'OP', 'evidence', `fault-s${ctx.seed}`, 'MEMORY-BACKFILL.md');
      const faultRun = runCrownMemoryBackfill({
        stateRoot: failRoot,
        sources: { contextBus: sources.contextBus },
        sourceReaders: {
          'crown-bus': () => {
            throw new Error('sim-injected-read-failure');
          },
        },
        writeCard: () => ({ ok: false, error: 'sim-injected-write-failure' }),
        now,
        policy: loadCrownDirectivePolicy(),
        ledgerPath: failLedgerPath,
      });
      if (faultRun.unreadSources.length !== 1 || faultRun.recordedNames.length !== 0 || faultRun.failedWrites.length !== 2) {
        return fail('fault-path-mismatch', `seed ${ctx.seed}: unread=${faultRun.unreadSources.length} recorded=${faultRun.recordedNames.length} failedWrites=${faultRun.failedWrites.length}`);
      }
      const faultLedger = readFileSync(failLedgerPath, 'utf8');
      if (!faultLedger.includes('미열람') || !faultLedger.includes('쓰기 실패')) {
        return fail('fault-ledger-missing', `seed ${ctx.seed}: fault ledger missing unread/write failure entries`);
      }

      ctx.recorder.event('sup:memory-backfill-crown', {
        seed: ctx.seed,
        recorded: run.recordedNames.length,
        pinned: run.pinnedNames.length,
        superseded: run.supersededExistingNames.length,
        promoted: run.promotedToCommonNames.length,
        recallHits: run.recall.hits,
        recallSampled: run.recall.sampled,
      });
      return { ok: true };
    },
  },
];
