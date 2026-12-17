// GATE-DESK-TICK-DIES-AFTER-MAILBOX (0.4.18 P0 · 12-17 20:46 KST → 12-18 01:0x KST). Replay of the night's gate-desk tick record.
// gate-desk.scale writes its own last-tick.json (summary ⊕ `level: 'live'` · #47196) and returns `{ at }` to the shared door; runLockedTick
// keeps a report written during the tick and lays the return value on top (TICK-RECORD-NO-CLOBBER). The door then took any record with
// `level` for the v2 supervisor report and printed `r.acted.length` → TypeError → every completed gate-desk tick exited 1 (graph run
// exception / retry-wait · «loop agent: undefined is not an object (evaluating 'r.acted.length')» on the trigger fires).
// Scene (r1b · the CLI entry itself = runCoordinatorTickCli, the `eln loop agent <id> tick` body):
// ① `gate-desk` through the real listed v3 door (real agent.yaml · real lock ⊕ record merge) with only the gate-desk.scale kind stubbed to
//   write today's desk record (pregate 21 queued · room 7 · steady) → no throw · exit code untouched · last-tick.json carries the lanes ·
//   the door printed the desk summary · ② a real v2 card (train-manager) whose body fails in observe → the v2 print path still runs
//   (its line carries the error) and the exit code is 1.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { KIND_RUNNERS, type KindRunner } from '../../../loop-agent/v3/kind-runners.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';

/** The desk record as gate-desk.scale wrote it at 12-17T12:26:16Z (numbers from that tick · lanes trimmed to the pregate row). */
const deskRecord = (at: string) => ({
  at,
  lanes: [{ lane: 'pregate', jobKind: 'pregate-light', queued: 21, oldestAgeMin: 18.4, estMin: 5.2, targetMin: 10, running: 4.6, room: 7, needSlots: -0.6, over: false, empty: false, held: 0, action: 'steady' }],
  requested: [], pending: 0, budget: { limitSec: 30, usedSec: 5.4 },
  inbox: { seen: 1, queued: 0, replied: 0, failed: [] },
  kpi: { lanesOverTarget: 1, pendingRequests: 0, tickUsedSec: 5.4 },
  level: 'live', replay: 'GATE-DESK-TICK-DIES-AFTER-MAILBOX',
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-TICK-DIES-AFTER-MAILBOX',
  title: 'The CLI tick door runs gate-desk (a listed body that writes its own level record) clean, and a v2 error tick still exits 1',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'gate-desk-tick');
    const now = new Date();
    const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
    const printed: string[] = []; const printedValues: unknown[] = []; const codes: number[] = []; const mailed: string[] = [];
    const base: Partial<CoordinatorTickPorts> = {
      stateRoot: root, now,
      replacedTab: () => null, inboxPass: async () => null, flushSpeakers: async () => {}, staleSec: () => undefined,
      mail: (key) => { mailed.push(key); },
      print: (v, _json, text) => { printedValues.push(v); printed.push(text); },
      setExitCode: (code) => { codes.push(code); },
    };
    const withState = async <T>(f: () => Promise<T>): Promise<T> => {
      const prev = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = root; // the body's phase overlay reads the same temp stateRoot
      try { return await f(); } finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
    };

    // ① the listed door · the gate-desk.scale kind writes its own record like the shipped runner (kind-runners.ts gateDeskScale)
    const scale: KindRunner = async ({ stateRoot, agentId }) => {
      const { mkdirSync, writeFileSync } = await import('node:fs');
      const home = agentHome(stateRoot, agentId ?? 'gate-desk');
      mkdirSync(home, { recursive: true });
      const summary = deskRecord(new Date().toISOString());
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify(summary));
      return { summary, text: 'gate-desk · pregate 줄 21 · room 7 → steady' };
    };
    let thrown: string | null = null;
    try {
      await withState(() => runCoordinatorTickCli({ id: 'gate-desk', json: true }, { ...base, loadCard: () => null, listedRunners: { ...KIND_RUNNERS, 'gate-desk.scale': scale } }));
    } catch (e) { thrown = e instanceof Error ? e.message : String(e); }
    let record: { lanes?: unknown[]; level?: string; replay?: string } = {};
    try { record = JSON.parse(readFileSync(join(agentHome(root, 'gate-desk'), 'last-tick.json'), 'utf8')); } catch { /* checked below */ }
    const deskPrinted = printedValues.some(v => !!v && typeof v === 'object' && Array.isArray((v as { lanes?: unknown }).lanes));
    const listed = { thrown, codes: [...codes], lanes: record.lanes?.length ?? 0, level: record.level ?? null, replayed: record.replay === 'GATE-DESK-TICK-DIES-AFTER-MAILBOX', deskPrinted };
    ctx.recorder.event('gate-desk.cli-listed', listed);
    if (thrown || codes.length || listed.lanes !== 1 || listed.level !== 'live' || !listed.replayed || !deskPrinted) return fail('the gate-desk tick must run through the CLI door without a throw or exit code', listed);

    // ② a real v2 card whose body fails in observe — the v2 print path and its exit code stay
    printed.length = 0; codes.length = 0;
    let v2Thrown: string | null = null;
    try {
      await withState(() => runCoordinatorTickCli({ id: 'train-manager' }, { ...base,
        agentPorts: async (card) => ({ memory: fileAgentMemory(root, card.id, card.supervisor), llm: null,
          post: (key: string) => { mailed.push(key); return mailed.length; }, beat: () => {}, close: () => {} }) as never,
        loadBody: async () => ({ observe: () => { throw new Error('sim observe failure'); }, plan: () => [], actions: {} }),
        nodeRunners: () => ({}) }));
    } catch (e) { v2Thrown = e instanceof Error ? e.message : String(e); }
    const v2 = { thrown: v2Thrown, codes: [...codes], line: printed.find(t => t.startsWith('train-manager ')) ?? null };
    ctx.recorder.event('gate-desk.cli-v2', v2);
    if (v2Thrown || !v2.line || !v2.line.includes('error') || !v2.codes.includes(1)) return fail('a v2 error tick must print its line and exit 1', v2);
    return { ok: true };
  },
}];
