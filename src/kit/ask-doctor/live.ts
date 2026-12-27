// ASK-THE-DOCTOR on HQ: the page of runs, the book of cases, one brain turn without tools, and one row for each answer.
// Runs in its own short process (`eln mission __ask-doctor`), so a question never holds the relay.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome } from '../../loop-agent/memory.js';
import { landHome } from '../../land-graph/land-graph.js';
import { appendAuditSafe, readAuditTail } from '../audit-ledger/index.js';
import { parseDenylist } from '../customer-name-guard/index.js';
import { readRunTable } from '../run-table/index.js';
import { answerQuestion, askPolicy, readQuestion, type AskAnswer, type AskFacts, type AskPolicy, type AskRow } from './index.js';
import { readLargeJson } from '../large-json.js';

export const asksPath = (stateRoot: string): string => join(agentHome(stateRoot, 'run-doctor'), 'asks.jsonl');
/** How many answers the counts look back on. */
const ROWS = 2_000; // not-policy: a read bound of an append-only file, far above one day of answers
interface LedgerGoal { status: string; at: string; progressAt?: string; pr?: number | null }

/** Did the goal get its pull request after the answer? null = it has not ended since, or the ledger is not readable. */
export function outcomeFrom(goals: Readonly<Record<string, LedgerGoal>>): AskFacts['outcome'] {
  return row => {
    const g = goals[row.goal];
    if (!g || (g.progressAt ?? g.at) <= row.at) return null;
    return g.status === 'done' ? true : g.status === 'carded' || g.status === 'failed' ? false : null;
  };
}

/** Every server HQ knows, also one with no goal and one that was given back: the page of runs names only those that work now. */
function serverNames(): string[] {
  const read = (f: () => readonly string[]): readonly string[] => { try { return f(); } catch { return []; } }; // the names of the page still go
  /* eslint-disable @typescript-eslint/no-require-imports */
  return [...read(() => (require('../resource-facts/index.js') as typeof import('../resource-facts/index.js')).resourceFacts().hosts.map(h => h.host)),
    ...read(() => {
      const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
      const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
      const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
      return loadFleet(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())).workers.map(w => w.host);
    })];
  /* eslint-enable @typescript-eslint/no-require-imports */
}

export async function answerOnHq(stateRoot: string, raw: Readonly<Record<string, unknown>>, host: string, o: { readonly now?: Date; readonly brain?: AskFacts['brain']; readonly policy?: AskPolicy; readonly servers?: () => readonly string[] } = {}): Promise<AskAnswer> {
  const p = o.policy ?? askPolicy(), now = o.now ?? new Date(), q = readQuestion(raw, p);
  if (!q) return { ok: false, code: 'invalid-question', status: 400 };
  const page = readRunTable(stateRoot, now), rows = readAuditTail<AskRow>(asksPath(stateRoot), ROWS);
  if (page.parts.fleet!.at === null) return { ok: false, code: 'runs-not-read', status: 503 };
  let goals: Record<string, LedgerGoal> = {}, customers: string[] = [];
  try { goals = (readLargeJson(join(agentHome(stateRoot, 'fleet-conductor'), 'ledger.json')) as { goals: typeof goals }).goals; } catch { /* outcomes are not known: no step is taken out */ }
  try { customers = parseDenylist(readFileSync(join(landHome(stateRoot), 'customer-names.txt'), 'utf8')); } catch { /* no list */ }
  const answer = await answerQuestion(q, {
    host, rows, now, runs: page.runs, outcome: outcomeFrom(goals),
    hidden: { hosts: [...new Set([host, ...(o.servers ?? serverNames)(), ...page.hosts.map(h => h.host), ...page.runs.flatMap(r => r.host ?? [])])], accounts: page.brains.flatMap(b => b.account ?? []), customers },
    brain: o.brain ?? (async prompt => (await import('../brain-door/prepare-llm.js')).prepareLlm()(prompt)),
  }, p);
  if (answer.ok) appendAuditSafe(asksPath(stateRoot), 'ask-doctor/1', { ...answer.row });
  return answer;
}
