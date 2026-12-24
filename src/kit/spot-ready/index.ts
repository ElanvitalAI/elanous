// SPOT-DIFFERENT-STILL-WORKS. S: a new machine was prepared by one long function. C: one step that stopped threw the whole machine away (12-23: 30 of
// 113 spots), also when only our own measurement was late. Q: how does a machine that stops at one step still do the work it can do?
// A: one subgraph (graphs/units/spot-ready.yaml), one node a step. A step is put right alone, and one that stays broken costs only its roles.
// Observe = the row of `record` · judge = the code of the stop and the `needs` of the step · recover = the repair node, then `later`.
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';

export const READY_STEPS = ['detect', 'source', 'versions', 'logins', 'check', 'think', 'commit', 'store', 'register'] as const;
export type ReadyStep = typeof READY_STEPS[number];
export type ReadyExit = 'ready' | 'limited' | 'later' | 'lost';
export type StopCode = 'reclaimed' | 'not-allowed' | 'ledger-held' | 'ledger-busy' | 'not-measured' | 'folder-in-the-way' | 'tree-unmanaged' | 'carries-login' | 'transfer-cut' | 'no-git-login' | 'history-cut' | 'tool-gone' | 'no-answer' | 'no-brain' | 'unknown';
export interface ReadyAsk { readonly host: string; readonly kind: 'spot' | 'fixed' | 'pod' | 'place'; readonly roles: readonly string[]; readonly laters?: number }
export interface Stopped { readonly step: ReadyStep; readonly code: StopCode; readonly why: string }
export interface ReadyResult { readonly roles: string[]; readonly gaveUp: Stopped[]; readonly repaired: { step: ReadyStep; code: StopCode }[]; readonly seconds: Partial<Record<ReadyStep, number>>; readonly why: string }
/** null = it passed · a text = it stopped there, and why. `roles` = the ones that are still to be had. */
export type ReadyPort = (ask: ReadyAsk, roles: readonly string[]) => Promise<string | null>;
export interface ReadyPorts {
  readonly now: () => number;
  /** A step that is not brought is not asked, and the row says so. */ readonly steps: Partial<Record<ReadyStep, ReadyPort>>;
  /** Puts right what stopped the step, before it is asked again. Nothing brought = it is only asked again. */ readonly repair?: (ask: ReadyAsk, stop: Stopped) => Promise<void>;
  /** Steps that already ask again by themselves: stopped once, they are not asked again here. */ readonly once?: readonly ReadyStep[];
  readonly record: (row: ReadyResult & { host: string; exit: ReadyExit }) => void | Promise<void>;
}

/** What the steps said on 12-23, by cause. The first that fits. */
const SAID: readonly (readonly [StopCode, RegExp])[] = [
  ['reclaimed', /cloud-api:|reclaimed by the cloud|SpotInstanceTermination|terminated-no-capacity|worker turned |worker is retiring/u],
  ['not-allowed', /no fleet capsule PASS|gateway spot:|no lease port/u],
  ['ledger-held', /spot fleet ledger lock held/u],
  ['ledger-busy', /acquireLockSync: timed out/u],
  ['not-measured', /readiness pending/u],
  ['folder-in-the-way', /mkdir: cannot create directory|is something else/u],
  ['tree-unmanaged', /unmanaged-or-worktree/u],
  ['carries-login', /carries a login/u],
  ['no-git-login', /could not read Username/u],
  ['history-cut', /unshallow|not whole|whole history/u],
  ['transfer-cut', /send-pack|sideband|hung up unexpectedly|Broken pipe/u],
  ['tool-gone', /error: GET \S+ - 404/u],
  ['no-brain', /no brain answered/u],
  ['no-answer', /timed out|unreachable|closed by remote|exit(?:ed)? 255|rc=255/u],
];
export const stopCode = (why: string): StopCode => SAID.find(([, said]) => said.test(why))?.[0] ?? 'unknown';
/** Nothing is known to be wrong with the machine itself. */
const NOT_ITS_FAULT: readonly StopCode[] = ['ledger-held', 'ledger-busy', 'not-measured'];
/** Asked again it says the same: a rule keeps the work away, or the step has already waited for the ledger. */
const ONCE: readonly StopCode[] = ['not-allowed', 'ledger-held'];

interface Said { /** the how many-th answer of this run */ readonly turn: number; readonly outcome: string; readonly stop?: Stopped; readonly roles: string[]; readonly gaveUp: Stopped[]; readonly repaired: { step: ReadyStep; code: StopCode }[]; readonly seconds: Partial<Record<ReadyStep, number>> }

/** The handlers of spot-ready@1 for one graph: `runGraph(graph, { deps: { root, inProcessHandlers: { ...own, ...readyHandlers(ports) } } })`. */
export function readyHandlers(ports: ReadyPorts): InProcessHandlerRegistry {
  type Ctx = Parameters<InProcessHandler>[0];
  const askOf = (ctx: Ctx) => ctx.input as ReadyAsk;
  const said = (ctx: Ctx, node: string) => (ctx.outputs[node] as { result?: Said } | undefined)?.result;
  /** Every node hands the whole state on, so the newest is the one that knows most. */
  const state = (ctx: Ctx): Said => [...READY_STEPS, 'repair'].map(n => said(ctx, n)).filter((x): x is Said => !!x)
    .reduce<Said>((a, b) => b.turn > a.turn ? b : a, { turn: 0, outcome: '', roles: [...askOf(ctx).roles ?? []], gaveUp: [], repaired: [], seconds: {} });
  const answer = (ctx: Ctx, s: Said) => ({ ok: true as const, outcome: s.outcome, result: { ...s, turn: s.turn + 1 } as unknown as Record<string, unknown>, evidence: { host: askOf(ctx).host } });
  const step = (name: ReadyStep): InProcessHandler => async ctx => {
    const ask = askOf(ctx), was = state(ctx), { needs, repairs } = ctx.nodeInput as { needs: string[]; repairs: number }, from = ports.now();
    // Nobody needs this step any more: the roles it was for are gone.
    if (!was.roles.some(r => needs.includes(r))) return answer(ctx, { ...was, outcome: 'ok', stop: undefined, seconds: { ...was.seconds, [name]: 0 } });
    let why: string | null;
    try { why = await ports.steps[name]?.(ask, was.roles) ?? null; } catch (e) { why = String(e instanceof Error ? e.message : e); }
    const seconds = { ...was.seconds, [name]: Math.round(((was.seconds[name] ?? 0) + (ports.now() - from) / 1000) * 10) / 10 };
    if (why === null) return answer(ctx, { ...was, outcome: 'ok', stop: undefined, seconds });
    const stop: Stopped = { step: name, code: stopCode(why), why: why.slice(0, 300) };
    if (stop.code === 'reclaimed') return answer(ctx, { ...was, outcome: 'end', stop, seconds });
    if (!ONCE.includes(stop.code) && !ports.once?.includes(name) && was.repaired.filter(r => r.step === name).length < repairs) return answer(ctx, { ...was, outcome: 'repair', stop, seconds });
    if (NOT_ITS_FAULT.includes(stop.code)) return answer(ctx, { ...was, outcome: 'end', stop, seconds });
    const roles = was.roles.filter(r => !needs.includes(r));
    return answer(ctx, { ...was, outcome: roles.length && name !== 'register' ? 'fewer' : 'end', stop, roles, gaveUp: [...was.gaveUp, stop], seconds });
  };
  return {
    ...Object.fromEntries(READY_STEPS.map(name => [`spot-ready-${name}`, step(name)])),
    'spot-ready-repair': async ctx => {
      const was = state(ctx), stop = was.stop!;
      // A repair that fails changes nothing: the step is asked again and says for itself how it stands.
      try { await ports.repair?.(askOf(ctx), stop); } catch { /* the step says it */ }
      return answer(ctx, { ...was, outcome: stop.step, repaired: [...was.repaired, { step: stop.step, code: stop.code }] });
    },
    'spot-ready-close': async ctx => {
      const ask = askOf(ctx), s = state(ctx), { laters_max } = ctx.nodeInput as { laters_max: number };
      const waits = !!s.stop && NOT_ITS_FAULT.includes(s.stop.code) && (ask.laters ?? 0) < laters_max;
      const exit: ReadyExit = waits ? 'later' : s.stop || !s.roles.length ? 'lost' : s.gaveUp.length ? 'limited' : 'ready';
      const result: ReadyResult = { roles: exit === 'ready' || exit === 'limited' ? s.roles : [], gaveUp: s.gaveUp, repaired: s.repaired, seconds: s.seconds,
        why: s.stop ? `${s.stop.step}: ${s.stop.why}` : s.gaveUp.map(g => `${g.step}: ${g.why}`).join(' · ') || 'every step passed' };
      let notWritten: string | undefined;
      try { await ports.record({ host: ask.host, exit, ...result }); } catch (e) { notWritten = String(e).slice(0, 200); }
      return { ok: true, outcome: exit, result: { ...result }, evidence: { host: ask.host, ...(notWritten ? { notWritten } : {}) } };
    },
  };
}

/** Of a graph that includes the unit without saying how its machines are asked: nothing is let in, and it says so. */
export const unboundReady: InProcessHandlerRegistry = readyHandlers({ now: Date.now, steps: { detect: async () => 'this graph has not said how its machines are asked: readiness pending' }, record: () => {} });
