// SIM-WORLD memory · MX5-TURN-END-EXTRACT (MEMORY-TURN-END-EXTRACT · 0.4.7 P2 · OP/claude)
// Proves opt-in turn-end memory extraction across 5 seeds:
// - 1 sourced durable candidate -> ADD (added === 1)
// - ephemeral status candidate -> NOOP (ephemeralSaved === 0)
// - secret-bearing candidate -> NOOP (secretSaved === 0)
// - sourceless candidate -> NOOP (sourcelessNoop === 1).
import { join } from 'node:path';
import { listSeatMemories } from '../../../seat-memory/seat-memory.js';
import { runTurnEndMemoryExtract } from '../../../seat-memory/turn-end-extract.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneMx5TurnEndExtract(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const seatDir = join(ctx.universeRoot, `mx5-seat-s${seed}`, 'seats', 'OP');
  const syntheticSecret = ['ghp', `seed${seed}1234567890abcdef1234567890abcd`].join('_');

  const res = runTurnEndMemoryExtract({
    enabled: true,
    seat: 'OP',
    dir: seatDir,
    now: new Date('2026-12-01T12:00:00.000Z'),
    candidates: [
      {
        name: `durable-rule-s${seed}`,
        description: `Durable verified pattern seed=${seed}`,
        body: `Verified procedure for seed ${seed}: always route pregate remotely.`,
        sourceEventId: `turn:mx5-${seed}`,
        kind: '확인된 방법',
        scope: 'seat',
      },
      {
        name: `ephemeral-s${seed}`,
        description: '현재 진행 중 상태',
        body: `Seed ${seed} is currently running and waiting for pregate right now.`,
        sourceEventId: `turn:mx5-eph-${seed}`,
      },
      {
        name: `secret-s${seed}`,
        description: 'Credential leak attempt',
        body: `Token value ${syntheticSecret} for testing exclusion.`,
        sourceEventId: `turn:mx5-sec-${seed}`,
      },
      {
        name: `sourceless-s${seed}`,
        description: 'No source event id',
        body: `Unverified suggestion without source for seed ${seed}.`,
      },
    ],
  });

  const saved = listSeatMemories(seatDir);
  if (
    res.added !== 1
    || res.noop !== 3
    || res.ephemeralSaved !== 0
    || res.secretSaved !== 0
    || res.sourcelessNoop !== 1
    || saved.length !== 1
    || saved[0]?.name !== `durable-rule-s${seed}`
  ) {
    return fail('mx5-contract-mismatch', JSON.stringify({ res, savedNames: saved.map((m) => m.name) }));
  }

  ctx.recorder.event('mem:mx5-turn-end-extract', {
    seed,
    engine: ctx.engine,
    added: res.added,
    noop: res.noop,
    ephemeralSaved: res.ephemeralSaved,
    secretSaved: res.secretSaved,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'MX5-TURN-END-EXTRACT',
    title: 'MX5-TURN-END-EXTRACT: 1 sourced candidate ADD, 0 ephemeral saved, 0 secret saved, sourceless NOOP across 5 seeds',
    run: sceneMx5TurnEndExtract,
  },
];
