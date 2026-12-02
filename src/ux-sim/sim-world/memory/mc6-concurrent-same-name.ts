// SIM-WORLD memory · MC6-CONCURRENT-SAME-NAME (MEMORY-SAME-NAME-WRITE-LOCK · 0.4.7 P2 · OP/claude)
// Proves that when two writers concurrently save the exact same seat memory `name`:
// 1. One writer succeeds and the contending writer explicitly receives `{ ok: false, code: 'conflict', conflict: true }` (0 false success).
// 2. The stored body file and `MEMORY.md` index remain 100% consistent with the winning write (0 body/index drift).
// 3. Subsequent writes succeed cleanly once the lock is released.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  findSeatMemory,
  readSeatMemoryIndex,
  saveSeatMemory,
  seatMemoryFileName,
  type SeatMemorySaveResult,
} from '../../../seat-memory/seat-memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneMc6ConcurrentSameName(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const seatDir = join(ctx.universeRoot, `mc6-seat-s${seed}`, 'seats', 'OP');
  const cardName = `concurrent-rule-s${seed}`;
  const contenderBox: { result: SeatMemorySaveResult | null } = { result: null };

  const winner = saveSeatMemory(
    {
      name: cardName,
      description: `winner-desc-s${seed}`,
      type: 'feedback',
      body: `winner-body-s${seed}`,
    },
    seatDir,
    'OP',
    {
      origin: `proc-a-s${seed}`,
      onLockAcquired: () => {
        contenderBox.result = saveSeatMemory(
          {
            name: cardName,
            description: `contender-desc-s${seed}`,
            type: 'feedback',
            body: `contender-body-s${seed}`,
          },
          seatDir,
          'OP',
          { origin: `proc-b-s${seed}` },
        );
      },
    },
  );

  const contender = contenderBox.result;
  if (!winner.ok) {
    return fail('winner-failed', JSON.stringify(winner));
  }
  if (!contender || contender.ok !== false || contender.code !== 'conflict' || contender.conflict !== true) {
    return fail('contender-missing-conflict', JSON.stringify(contender));
  }

  // Verify 0 body/index drift and lock cleanup
  const file = seatMemoryFileName(cardName);
  if (existsSync(join(seatDir, `.lock.${file}`))) {
    return fail('lock-not-released', `.lock.${file} remained after save`);
  }
  const stored = findSeatMemory(seatDir, cardName);
  const index = readSeatMemoryIndex(seatDir);
  if (
    !stored
    || stored.body !== `winner-body-s${seed}`
    || stored.description !== `winner-desc-s${seed}`
    || !index.includes(`winner-desc-s${seed}`)
    || index.includes(`contender-desc-s${seed}`)
  ) {
    return fail('body-index-drift', JSON.stringify({ stored, index }));
  }

  // Subsequent sequential update after lock release succeeds cleanly
  const followUp = saveSeatMemory(
    {
      name: cardName,
      description: `updated-desc-s${seed}`,
      type: 'feedback',
      body: `updated-body-s${seed}`,
    },
    seatDir,
    'OP',
    { origin: `proc-b-retry-s${seed}` },
  );
  if (!followUp.ok || findSeatMemory(seatDir, cardName)?.body !== `updated-body-s${seed}`) {
    return fail('post-lock-retry-failed', JSON.stringify(followUp));
  }
  if (!readSeatMemoryIndex(seatDir).includes(`updated-desc-s${seed}`)) {
    return fail('post-lock-index-drift', readSeatMemoryIndex(seatDir));
  }

  ctx.recorder.event('mem:mc6-concurrent-same-name', {
    seed,
    engine: ctx.engine,
    cardName,
    winnerOk: winner.ok,
    contenderCode: contender.code,
    bodyIndexDrift: 0,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'MC6-CONCURRENT-SAME-NAME',
    title: 'MC6-CONCURRENT-SAME-NAME: concurrent same-name seat memory save reports conflict with 0 false success and 0 body/index drift across 5 seeds',
    run: sceneMc6ConcurrentSameName,
  },
];
