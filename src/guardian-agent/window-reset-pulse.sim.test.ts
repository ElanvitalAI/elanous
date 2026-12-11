// LLM-WINDOW-RESET-EVENT — the pulse entry (terra 12-10 must-fix 1): the REAL runResidentPulse on the guardian sim world, only
// the external refresh boundary scripted. codex default at 100 % (L3) with a known resetsAt → a pulse 40 s after it raises
// fuel-reset → the 연료관 sub runs → refresh-fuel is called (the provider now says 0 %) → phase-set → ONE llm.window.reset ·
// default back on the subscription route (L0). A pulse before the reset time neither wakes nor refreshes. Literals (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from './def.js';
import { runFuelPhase } from './fuel-phase-run.js';
import { runResidentPulse } from './pulse.js';
import type { UsageAccount } from './fuel.js';
import { llmAccountDecision, resetLlmDecisionCache } from '../kit/resource-facts/llm-decide.js';
import { simWorldDevices, type GuardianWorld } from '../ux-sim/sim-world/guardian/scenarios.js';
import { seededRandom } from '../ux-sim/sim-world/fed-org/model.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); resetGuardianDef(); });

test('pulse: resetsAt + 40 s → fuel-reset → refresh-fuel → phase-set → one llm.window.reset · default routed again', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'window-reset-pulse-')); roots.push(universeRoot);
  const base = { world: 'guardian', scenarioId: 'window-reset', seed: 1, engine: 'legacy', universeRoot, recorder: { event: () => {} } };
  const w = await simWorldDevices.find(d => d.id === 'GUARDIAN-WORLD')!.create({ ...base, random: seededRandom(1) } as never) as GuardianWorld;
  const restore = w.packEnv();
  try {
    const T0 = new Date('2026-12-10T07:00:00.000Z');
    const RESET = T0.getTime() + 10 * 60_000;
    const before: UsageAccount[] = [
      { provider: 'codex', account: 'team', usedPercent: 20, status: 'ok' }, { provider: 'codex', account: 'third', usedPercent: 20, status: 'ok' },
      { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok', resetsAt: RESET },
    ];
    w.usage = before;
    runFuelPhase(w.fuelPorts(T0));
    const routed = (now: Date) => { resetLlmDecisionCache(); return llmAccountDecision('sim', now).accounts.find(a => a.provider === 'openai-codex' && a.account === 'default')!; };
    expect(routed(T0).level).toBe('L3');
    let snapTs = T0.getTime(); let refreshes = 0;
    const pulse = (now: Date) => runResidentPulse({ ...w.deps(now, { fuel: true }),
      fuelSnapshot: () => ({ ts: snapTs, accounts: w.usage }),
      refreshFuel: () => { refreshes++; snapTs = now.getTime(); if (now.getTime() >= RESET) w.usage = [...before.slice(0, 2), { provider: 'codex', account: 'default', usedPercent: 0, status: 'ok', resetsAt: RESET + 7 * 86_400_000 }]; } });
    // before the reset time: the snapshot is fresh, no wake
    const r0 = pulse(new Date(T0.getTime() + 5 * 60_000));
    expect(refreshes).toBe(0);
    expect(routed(new Date(T0.getTime() + 5 * 60_000)).level).toBe('L3');
    // 40 s after the reset: the real pulse wakes the 연료관 by fuel-reset and refreshes
    const now = new Date(RESET + 40_000);
    const r1 = pulse(now);
    expect(r1.spawned.some(s => s.includes('fuel') && s.includes('fuel-reset'))).toBe(true);
    expect(refreshes).toBe(1);
    expect(routed(now).level).toBe('L0');
    expect(routed(now).subscriptionRoutable).toBe(true);
    expect(r0.spawned.some(s => s.includes('fuel-reset'))).toBe(false);
    // the event left its row in the guardian memory (the 연료관's observation marks) — once: the next pulse adds none
    const memText = JSON.stringify(w.memory.readState().sent);
    expect(memText).toContain('llm-window-obs:openai-codex:default');
    const r2 = pulse(new Date(RESET + 4 * 60_000));
    expect(r2.spawned.some(s => s.includes('fuel-reset'))).toBe(false);
    expect(refreshes).toBe(1);
  } finally { restore(); }
}, 60_000);
