// SIM-WORLD op-channel · OP-SEAT-MODEL-DESIRED (CEO 12-04 07:01 «slash command 로만 고칠 수 있는 게 결함»): a seat's brain model is
// set from outside through the nexus world ledger and the seat converges at its turn boundary. Real code throughout — the
// world ledger (sqlite in the scenario universe), the LLM catalog resolver, the session selection, the seat-model driver;
// fakes only at the boundaries (the host's CLI/credential preflight · what the session ran before · the clock).
// Six axes × five seeds, literal expectations (rule 11):
//   idle → applied + observed · busy → held, applied at the boundary, same session · unknown id → refused, ledger untouched ·
//   provider auth fails → observed stays old + reason · a person's /model → ledger written (CEO) · offline → applied at start ·
//   plus: a newer seat directive wins · the seat's /model tier file is cleared by an explicit model.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearSessionProvider, getSessionProvider } from '../../../tui-client/session-provider.js';
import { _resetSeatModelConvergeForTest, convergeFromWake, convergeSeatModelForSession, recordHumanSeatModel, type SeatModelConvergeDeps } from '../../../tui-client/seat-model-converge.js';
import { readSeatModelView, writeSeatModelDesired } from '../../../seat/seat-model-desired.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { createSeatModelDriver } from '../../../tui/seat-model-port.js';
import { parseNextTuiModelCommand, seatTierPath } from '../../../tui/slash/model.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** Per seed: the seat, the id typed, and what the ledger/session must hold afterwards. Codex model ids are read from the
 *  LLM catalog by route name (catalog data, not the code under test — the resource-facts ratchet keeps model ids out of src). */
const routeId = (route: string): string => catalogRouteModelId(route);
const CASES = [
  { seat: 'OP', typed: 'claude:opus', id: () => 'claude:opus', family: 'acp:claude', provider: 'auto' },
  { seat: 'TC', typed: 'terra', id: () => routeId('terra'), family: 'openai-codex', provider: 'openai-codex' },
  { seat: 'UX', typed: 'sol', id: () => routeId('sol'), family: 'openai-codex', provider: 'openai-codex' },
  { seat: 'OPT', typed: 'claude:haiku', id: () => 'claude:haiku', family: 'acp:claude', provider: 'auto' },
  { seat: 'MK', typed: 'openai-codex:terra', id: () => routeId('terra'), family: 'openai-codex', provider: 'openai-codex' },
] as const;
/** What every seat ran before the change (the session's prior brain). */
const BEFORE = (): { model: string; provider: string } => ({ model: routeId('luna'), provider: 'openai-codex' });
const T0 = Date.parse('2026-12-04T07:10:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-SEAT-MODEL-DESIRED',
  title: "a seat's model set from outside (ledger) converges at the turn boundary · busy held · unknown refused · auth fail keeps old + reason · a person's /model writes the ledger · offline applies at start",
  async run(ctx) {
    _resetSeatModelConvergeForTest();
    try {
      for (let i = 0; i < 5; i++) {
        const seed = ctx.seed + i;
        const k = CASES[((seed % 5) + 5) % 5]!;
        const c = { seat: k.seat, typed: k.typed, id: k.id(), family: k.family, sel: { provider: k.provider, model: k.id() } };
        const before = BEFORE();
        const root = join(ctx.universeRoot, `seat-model-s${seed}`);
        mkdirSync(root, { recursive: true });
        let clock = T0 + seed * 60_000;
        const now = (): Date => new Date((clock += 1_000));
        const preflightOk = async (): Promise<string | null> => null;
        const deps = (over: Partial<SeatModelConvergeDeps> = {}): SeatModelConvergeDeps => ({
          seat: c.seat, stateRoot: root, instanceRoot: root, now, preflight: preflightOk,
          current: (sid) => { const s = getSessionProvider(sid); return s ? { model: s.model, provider: s.provider } : { ...before }; },
          ...over,
        });

        // ① idle: the ledger is written from outside → the next boundary applies it and reports observed.
        mkdirSync(join(root, 'seat-model'), { recursive: true });
        writeFileSync(seatTierPath(root, c.seat), `${JSON.stringify({ seat: c.seat, tier: 'best', choice: 'deep', at: new Date(T0).toISOString() })}\n`);
        const w1 = writeSeatModelDesired({ stateRoot: root, seat: c.seat, model: c.typed, by: 'OP', reason: `sim seed ${seed}`, now });
        if (!w1.ok) return fail('write-refused', `seed ${seed}: ${w1.message}`);
        if (w1.row.model !== c.id || w1.row.provider !== c.family || w1.row.writtenBy !== 'OP' || w1.row.reason !== `sim seed ${seed}`) {
          return fail('ledger-row', `seed ${seed}: ${JSON.stringify(w1.row)}`);
        }
        const sidIdle = `idle-${seed}`;
        const o1 = await convergeSeatModelForSession(sidIdle, deps());
        const s1 = getSessionProvider(sidIdle);
        if (o1.kind !== 'applied' || s1?.provider !== c.sel.provider || s1?.model !== c.sel.model) return fail('idle-not-applied', `seed ${seed}: ${o1.kind} ${JSON.stringify(s1)}`);
        const v1 = readSeatModelView(root, c.seat);
        if (v1.state !== 'converged' || v1.observed?.model !== c.id || v1.observed?.provider !== c.family || v1.observed?.reportedBy !== c.seat) {
          return fail('idle-observed', `seed ${seed}: ${JSON.stringify(v1)}`);
        }
        if (existsSync(seatTierPath(root, c.seat))) return fail('tier-not-cleared', `seed ${seed}: an explicit model must supersede the /model tier file`);
        if ((await convergeSeatModelForSession(sidIdle, deps())).kind !== 'unchanged') return fail('reapplied', `seed ${seed}: same revision applied twice`);

        // ② busy: a wake during a running turn is held; the in-flight selection never changes; applied at the boundary, same session.
        const sidBusy = `busy-${seed}`;
        let busy = true;
        const driver = createSeatModelDriver({
          busy: () => busy,
          apply: async (req) => {
            const o = await convergeFromWake(sidBusy, { provider: req.provider, ...(req.model ? { model: req.model } : {}) }, deps());
            return o.kind === 'applied' || o.kind === 'unchanged' ? 'applied-next-turn' : 'failed';
          },
        });
        const w2 = writeSeatModelDesired({ stateRoot: root, seat: c.seat, model: c.typed, by: 'GUARDIAN', reason: 'busy wake', now });
        if (!w2.ok) return fail('write-refused', `seed ${seed}: ${w2.message}`);
        const held = await driver.request({ requestId: `r-${seed}`, provider: c.sel.provider, model: c.sel.model });
        if (held !== 'deferred-until-turn-boundary' || getSessionProvider(sidBusy) !== undefined) return fail('busy-mutated', `seed ${seed}: ${held} ${JSON.stringify(getSessionProvider(sidBusy))}`);
        busy = false;
        const ended = await driver.turnEnded();
        const s2 = getSessionProvider(sidBusy);
        if (ended !== 'applied-next-turn' || s2?.model !== c.sel.model) return fail('boundary-not-applied', `seed ${seed}: ${ended} ${JSON.stringify(s2)}`);

        // ③ unknown model id: refused with a hint, the ledger row is untouched.
        const before3 = readSeatModelView(root, c.seat).desired?.revision;
        const w3 = writeSeatModelDesired({ stateRoot: root, seat: c.seat, model: 'claude:imaginary-9', by: 'OP', now });
        if (w3.ok || w3.code !== 'unknown-model' || !w3.message.includes('known: ')) return fail('unknown-accepted', `seed ${seed}: ${JSON.stringify(w3)}`);
        if (readSeatModelView(root, c.seat).desired?.revision !== before3) return fail('unknown-wrote', `seed ${seed}`);

        // ④ the host cannot run it (CLI not signed in / no credential): the seat keeps its old model and reports old + reason.
        const sidAuth = `auth-${seed}`;
        const w4 = writeSeatModelDesired({ stateRoot: root, seat: c.seat, model: c.typed, by: 'OP', reason: 'auth axis', now });
        if (!w4.ok) return fail('write-refused', `seed ${seed}: ${w4.message}`);
        const o4 = await convergeSeatModelForSession(sidAuth, deps({ preflight: async () => 'claude CLI is not signed in on this host' }));
        const v4 = readSeatModelView(root, c.seat);
        if (o4.kind !== 'refused' || getSessionProvider(sidAuth) !== undefined) return fail('auth-applied', `seed ${seed}: ${o4.kind}`);
        if (v4.state !== 'diverged' || v4.observed?.model !== before.model || v4.note !== 'claude CLI is not signed in on this host') {
          return fail('auth-observed', `seed ${seed}: ${JSON.stringify(v4)}`);
        }

        // The CLI becomes available without a new ledger revision: the next boundary retries.
        const retry = await convergeSeatModelForSession(sidAuth, deps());
        if (retry.kind !== 'applied' || retry.revision !== w4.row.revision || getSessionProvider(sidAuth)?.model !== c.id) return fail('retry-not-applied', `seed ${seed}: ${retry.kind}`);
        if (readSeatModelView(root, c.seat).state !== 'converged') return fail('retry-not-reported', `seed ${seed}`);

        // ⑤ a person types /model <id> in the seat: the same selection, and the ledger is written as CEO (single source of truth).
        const sidHuman = `human-${seed}`;
        const parsed = parseNextTuiModelCommand(`/model ${c.typed}`);
        if (parsed.kind !== 'provider' || parsed.providerCommand !== `use ${c.sel.provider} ${c.sel.model}`) return fail('slash-parse', `seed ${seed}: ${JSON.stringify(parsed)}`);
        const written = recordHumanSeatModel(sidHuman, { provider: c.sel.provider, model: c.sel.model }, deps());
        const v5 = readSeatModelView(root, c.seat);
        if (written !== c.id || v5.desired?.writtenBy !== 'KING' || v5.desired?.reason !== `/model in the ${c.seat} TUI` || v5.state !== 'converged') {
          return fail('human-not-recorded', `seed ${seed}: ${written} ${JSON.stringify(v5)}`);
        }
        if ((await convergeSeatModelForSession(sidHuman, deps())).kind !== 'unchanged') return fail('human-reapplied', `seed ${seed}`);

        // ⑥ offline: desired written while no TUI runs → the next start's first boundary applies it.
        const w6 = writeSeatModelDesired({ stateRoot: root, seat: c.seat, model: c.typed, by: 'OP', reason: 'offline', now });
        if (!w6.ok) return fail('write-refused', `seed ${seed}: ${w6.message}`);
        const sidBoot = `boot-${seed}`;
        const o6 = await convergeSeatModelForSession(sidBoot, deps());
        if (o6.kind !== 'applied' || o6.revision !== w6.row.revision || getSessionProvider(sidBoot)?.model !== c.sel.model) return fail('offline-not-applied', `seed ${seed}: ${o6.kind}`);

        // ⑦ a seat directive newer than the ledger row (a DSP claim for a hand) wins — newest choice, no flip-flop.
        writeFileSync(join(root, 'seat-model', `${c.seat}.json`), `${JSON.stringify({ seat: c.seat, cell: 'C-1', score: 1, reasons: ['sim'], tier: 'easy',
          provider: 'openai-codex', model: before.model, by: 'dsp', at: new Date(clock + 3_600_000).toISOString() })}\n`);
        const w7 = writeSeatModelDesired({ stateRoot: root, seat: c.seat, model: c.typed, by: 'OP', now });
        if (!w7.ok) return fail('write-refused', `seed ${seed}: ${w7.message}`);
        const sidHand = `hand-${seed}`;
        if ((await convergeSeatModelForSession(sidHand, deps())).kind !== 'directive-newer' || getSessionProvider(sidHand) !== undefined) {
          return fail('directive-overridden', `seed ${seed}`);
        }
        for (const sid of [sidIdle, sidBusy, sidAuth, sidHuman, sidBoot, sidHand]) clearSessionProvider(sid);
        ctx.recorder.event('op-channel:seat-model-desired', { seed, seat: c.seat, id: c.id, revisions: w7.row.revision });
      }
      return { ok: true };
    } finally {
      _resetSeatModelConvergeForTest();
    }
  },
}];
