import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bindGateDeskScale, GATE_DESK_SCALE } from '../../elan-sim/gate-desk-scale.js';
import type { ElanSimEvent } from '../../elan-sim/binder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN_MS = 60_000;
const FACTS = {
  job_kind: 'pregate-light',
  queued: 3,
  room: 0,
  guardian: { host: 'synthetic-preflight-host', rate_usd: 1, plan_cap_slots: 4, spend_krw: 10_000, cap_krw: 10_000, usd_krw: 1_400 },
} as const;

async function driveTwoTicks(repoRoot: string, stateRoot: string): Promise<ElanSimEvent[]> {
  const events: ElanSimEvent[] = [];
  let tick = 0;
  const { runners } = bindGateDeskScale(repoRoot, 'GATE-DESK', FACTS, event => events.push({ ...event, tick }));
  const runner = runners[GATE_DESK_SCALE]!;
  const t0 = Date.parse('2026-12-12T03:00:00.000Z');
  tick = 1;
  await runner({ stateRoot, nowMs: t0 } as Parameters<typeof runner>[0]);
  tick = 2;
  await runner({ stateRoot, nowMs: t0 + 3 * MIN_MS } as Parameters<typeof runner>[0]);
  return events;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-B9611FFB158C0F633B1F-PROOF',
    title: 'Prove same-tick budget refusal routes the GUARDIAN card to OP',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'gate-desk-proof-'));
      try {
        const repoRoot = resolve(import.meta.dir, '../../../..');
        const events = await driveTwoTicks(repoRoot, stateRoot);
        const acted = events.filter(event => event.kind === 'acted');
        const refused = events.filter(event => event.tick === 2 && event.kind === 'refused' && event.row === 'scale-up');
        const card = events.find(event => event.tick === 2 && event.kind === 'card' && event.row === 'scale-up');
        const expected = {
          acted: 0,
          refusedAtTick: 2,
          refusedRow: 'scale-up',
          cardFrom: 'GUARDIAN',
          cardTo: 'OP',
        } as const;
        const observed = {
          acted: acted.length,
          refusedAtTick: refused[0]?.tick ?? null,
          refusedRow: refused[0]?.row ?? null,
          cardFrom: card?.from ?? null,
          cardTo: card?.to ?? null,
        } as const;
        ctx.recorder.event('gate-desk.same-tick-budget-proof', { engine: ctx.engine, expected, observed });
        const ok =
          observed.acted === expected.acted &&
          refused.length === 1 &&
          observed.refusedAtTick === expected.refusedAtTick &&
          observed.refusedRow === expected.refusedRow &&
          observed.cardFrom === expected.cardFrom &&
          observed.cardTo === expected.cardTo;
        return ok ? { ok: true } : simWorldFailure(`expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}`);
      } catch (error) {
        return simWorldFailure(`gate-desk proof threw: ${String(error)}`);
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
