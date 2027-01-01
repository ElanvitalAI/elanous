// PAID-ROAD-BY-USE — which use does this call serve, and may that use go on with a brain that costs money?
// S: `fallback_credits` was one answer for every call. On 12-28/29 side calls nobody named (170 from hand tabs, 63 from self-review, a test
//    script) went on with OpenRouter in silence, because a brain without a key counted as «chosen to pay».
// Q: who may start to pay by itself, and who must stay on subscriptions?
// A: uses.yaml `paid_road` names the use of a call by its role, its process or its seat; the use's own `pays` answers. A call without a use never
//    pays, a person's terminal pays only when the person's own `llm.fallbackChain` names a paid step, a test process only when its starter said so.
//    Faces: every refusal is a `paid-not-allowed` row in `llm.router fallback-candidates` · every paid turn one `llm.router paid-turn` row with
//    road and price, one line in resource-facts/auto-paid · a use that must pay is named in uses.yaml, never in code.
import { debug } from '../debug/log.js';
import { recordAutoPaid, type AutoPaidTurn } from '../kit/resource-facts/auto-paid.js';
import { paidFallbackAllowed, PAID_FALLBACK_ENV, paysCredits } from '../kit/resource-facts/paid-provider.js';
import { testFakeLlmUniverse } from '../ux-sim/fake-llm.js';
import { testLiveActive } from '../cli/test-live-llm.js';
import type { LLMOpts } from './types.js';

/** The person's own terminal or chat: no row in uses.yaml, the person's setting answers. */
export const TERMINAL_USE = 'terminal';
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
const usesFile = (): Obj => {
  try { return ((require('../kit/resource-facts/llm-pack.js') as typeof import('../kit/resource-facts/llm-pack.js')).loadLlmPack().raw?.uses ?? {}) as Obj; } catch { return {}; }
};

let processKind: string | null = null;
/** What this process is (`harness` · `self-review` · `tui` …), said where it opens its log. The first word stays: a harness that later opens a
 *  second log is still a harness. null = forget it (scenes). */
export function declareProcessKind(kind: string | null): void { processKind = kind === null ? null : processKind ?? kind; }
export const processKindNow = (): string | null => processKind;

/** The use a call serves: named by the caller, else by its role, its process, or — for the turn of a terminal — its seat. null = nobody said. */
export function useOfCall(opts: Pick<LLMOpts, 'use' | 'usageRole'>, uses: Obj = usesFile(), env: NodeJS.ProcessEnv = process.env): string | null {
  if (opts.use) return opts.use;
  const road = isObj(uses.paid_road) ? uses.paid_road : {};
  const row = (name: string): Obj => isObj(road[name]) ? road[name] as Obj : {};
  const kind = processKind ? text(row('processes')[processKind]) ?? text(row('processes')[processKind.split(':')[0]!]) : null;
  if (kind) return kind;
  const role = opts.usageRole ? text(row('roles')[opts.usageRole]) : null;
  if (role) return role;
  if (opts.usageRole !== 'main' && opts.usageRole !== 'research') return null;
  const seat = env.ELANOUS_TRACK?.trim();
  return seat ? text(row('seats')[seat]) ?? text(row('seats').default) : TERMINAL_USE;
}

/** Did the person write a paid step into the own setting? The shipped policy chain is not the person's word. */
function personAllows(): boolean {
  try {
    const { getUserConfig } = require('../user-config.js') as typeof import('../user-config.js');
    const chain = getUserConfig().llm.fallbackChain as readonly string[] | undefined;
    const { providerNamesFromFallbackChain } = require('../session-runtime/retry-policy.js') as typeof import('../session-runtime/retry-policy.js');
    return Array.isArray(chain) && chain.some(step => step === 'codex-credits' || providerNamesFromFallbackChain([step]).some(paysCredits));
  } catch { return false; }
}

/** May this call go on with a paid brain it did not begin on? */
export function mayStartPaying(opts: Pick<LLMOpts, 'use' | 'usageRole' | 'subscriptionOnly'>): { readonly use: string | null; readonly allowed: boolean } {
  const uses = usesFile(), use = useOfCall(opts, uses);
  if (opts.subscriptionOnly || !use || !paidFallbackAllowed()) return { use, allowed: false };
  // A test or simulated process: only the starter's own word, never the shipped default.
  if (testFakeLlmUniverse() && !testLiveActive() && process.env[PAID_FALLBACK_ENV] !== '1') return { use, allowed: false };
  if (use === TERMINAL_USE) return { use, allowed: personAllows() };
  const row = isObj(uses.uses) && isObj(uses.uses[use]) ? uses.uses[use] as Obj : null;
  // A Pod child has no policy file: its host's answer in the Job's environment (asked above) is the whole answer.
  if (!row) return { use, allowed: process.env.ELANOUS_SUBSTRATE === 'pod' && !isObj(uses.uses) && use !== 'review' };
  return { use, allowed: row.pays === 'credits_first' || row.pays === 'credits_only' || row.pays === 'credits' };
}

/** The refusal a person or a program reads when only paid brains were left. */
export function paidRefusalLine(names: readonly string[], use: string | null): string {
  return `구독을 쓸 수 없어 기다립니다 — 유료 두뇌(${names.join(', ')})로는 자동으로 넘어가지 않습니다(용도: ${use ?? '이름 없음'}). 구독에 다시 로그인하거나, 유료를 쓰려면 /model 로 직접 고르세요`;
}

/** A turn that moved to a paid brain was answered: one row in the spend ledger, one line in the log, with road and price. */
export function notePaidTurn(turn: Omit<AutoPaidTurn, 'at'>): void {
  recordAutoPaid(turn);
  debug.log('llm.router', 'paid-turn', { ...turn }, { level: 'warn' });
}

/** One line to whoever asked. A caller with its own line gets it there; a program without one reads it on stderr. A full-screen terminal has no
 *  stderr to write on: its turn has a status line, and its other calls are in the log. */
export function sayPaidSwitch(opts: Pick<LLMOpts, 'onPaidSwitch'>, line: string): void {
  try {
    if (opts.onPaidSwitch) opts.onPaidSwitch(line);
    else if (processKind !== 'tui') process.stderr.write(`${line}\n`);
  } catch { /* saying it must not end the turn */ }
}
