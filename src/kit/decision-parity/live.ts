// kit/decision-parity live ports — reads the director rules (<seat-state>/OPS/OPS-RULES.md «OP 지휘자 규칙») and the seat's
// DECISIONS-<seat>.tsv (seat cwd), builds the turn block, judges the reply. Fail-open: a missing file leaves its lines out; nothing
// here throws into a turn. Seats = the purpose seats (graphs/policies/op-purpose.yaml `seats`) ⊕ DIRECTOR.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildDecisionParityBlock, judgeDecisionReply, parseRuleSection, type DecisionVerdict, type DirectorRule } from './index.js';

const req = <T>(p: string): T => require(p) as T;

export interface DecisionParityDeps {
  readonly rulesPath?: string;
  readonly decisionsPath?: string | null;
  readonly seats?: readonly string[];
}

/** `<seat-state>/OPS/OPS-RULES.md` (ELANOUS_SEAT_STATE overrides · isolation-aware root otherwise). */
export function defaultDirectorRulesPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.ELANOUS_SEAT_STATE?.trim()
    || req<typeof import('../../knowledge/docs-roots.js')>('../../knowledge/docs-roots.js').defaultSeatStateRoot(env);
  return join(root, 'OPS', 'OPS-RULES.md');
}

/** The seats whose turns carry the block: the purpose seats ⊕ DIRECTOR. */
export function decisionParitySeats(): string[] {
  let seats: string[] = [];
  try { seats = [...req<typeof import('../op-purpose/live.js')>('../op-purpose/live.js').liveOpPurposePolicy().seats]; } catch { seats = ['OP']; }
  return [...new Set([...seats.map((s) => s.toUpperCase()), 'DIRECTOR'])];
}

let ruleCache: { path: string; mtimeMs: number; rules: DirectorRule[] } | null = null;

export function readDirectorRules(path: string = defaultDirectorRulesPath()): DirectorRule[] {
  try {
    if (!existsSync(path)) return [];
    const mtimeMs = statSync(path).mtimeMs;
    if (ruleCache && ruleCache.path === path && ruleCache.mtimeMs === mtimeMs) return ruleCache.rules;
    const rules = parseRuleSection(readFileSync(path, 'utf8'));
    ruleCache = { path, mtimeMs, rules };
    return rules;
  } catch { return []; }
}

export function resetDecisionParityCacheForTest(): void { ruleCache = null; }

function seatApplies(seat: string, deps: DecisionParityDeps): boolean {
  return (deps.seats ?? decisionParitySeats()).includes(seat.toUpperCase());
}

/** The turn block for a decision seat (null = not a decision seat). `situation` = the turn's words (prompt ⊕ inbox ⊕ world). */
export function decisionParityBlockForSeatTurn(seat: string, cwd: string, situation: string, deps: DecisionParityDeps = {}): string | null {
  try {
    if (!seatApplies(seat, deps)) return null;
    const rules = readDirectorRules(deps.rulesPath ?? defaultDirectorRulesPath());
    const decisionsPath = deps.decisionsPath === undefined ? join(cwd, `DECISIONS-${seat.toUpperCase()}.tsv`) : deps.decisionsPath;
    let decisionsTsv: string | null = null;
    try { if (decisionsPath && existsSync(decisionsPath)) decisionsTsv = readFileSync(decisionsPath, 'utf8'); } catch { decisionsTsv = null; }
    const block = buildDecisionParityBlock({ rules, decisionsTsv, situation });
    try {
      req<typeof import('../../debug/log.js')>('../../debug/log.js').debug.log('decision-parity', 'block', {
        seat: seat.toUpperCase(), rules: rules.length, chars: block.length, recalled: (block.match(/^- \[R\d+/gmu) ?? []).length,
      });
    } catch { /* log only */ }
    return block;
  } catch { return null; }
}

/** Turn end: the verdict of a decision seat's reply (null = not a decision seat) · logged as `decision-parity` `judged`. */
export function judgeDecisionTurn(seat: string, sessionId: string | null, reply: string, stage: 'first' | 'repair', deps: DecisionParityDeps = {}): DecisionVerdict | null {
  try {
    if (!seatApplies(seat, deps)) return null;
    const v = judgeDecisionReply(reply);
    try {
      req<typeof import('../../debug/log.js')>('../../debug/log.js').debug.log('decision-parity', 'judged', {
        seat: seat.toUpperCase(), sessionId, stage, verdict: v.verdict, decisions: v.decisions.length,
        missing: v.decisions.filter((d) => d.missing.length).map((d) => d.missing.join(',')),
      }, v.verdict === 'incomplete' ? { level: 'warn' } : undefined);
    } catch { /* log only */ }
    return v;
  } catch { return null; }
}
