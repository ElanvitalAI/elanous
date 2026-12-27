// CLASH-SERVER-REACHES-BRAINS — the brains a check server asks about a clash. It holds no login: HQ's relay answers, and the relay's address is
// in this server's own home (the spot kit wrote it there). The run's own state folder is empty, so an address looked up there was never found:
// every clash that needed a brain ended «door=unavailable» (12-25). The relay key is read as everywhere, so a renewed key is seen mid-run.
import { join } from 'node:path';
import { prodInstanceRoot } from '../../instance/resolve.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import type { LlmResolve } from '../../kit/smart-merge/conflict-ladder.js';
import { debug } from '../../debug/log.js';
import { makeHqRelayProvider } from '../../llm/brain-relay/client.js';
import { liveRelayPolicy } from '../../llm/brain-relay/policy.js';
import { BRAIN_RELAY_PATH } from '../../llm/brain-relay/server.js';
import { keyFromCacheOrEnv } from '../../config.js';
import { relayUrlHere } from '../../llm/brain-relay/serve-facts.js';
import { sensitivePathKind } from '../../seat-loop/op-decide.js';
import { applyEdits, diffWithout, fixupAsk, FIXUP_SYSTEM, readEdits } from './fixup-edits.js';
import { coveredLineRead, type Covered } from './covered-line.js';
import { doorResolveWith } from './live.js';
import { namedLinesRead, NOBODY_ELSE } from './named-lines.js';
import { secondRead, type ReadAsk } from './second-read.js';
import type { SmartMergeGraphPolicy } from './plan.js';

/** Files of security, secrets, money or deletion: only the guarded brains solve them, and the pull request is held for a reader. */
export const guardedClash = (paths: readonly string[]): string[] => paths.filter(p => security4Hits([p]).length > 0 || ['secret', 'security', 'money'].includes(sensitivePathKind(p) ?? ''));

/** The relay address of this server: a launcher's pin, else the kit's file in the homes given, first one that has it. */
export function serverRelayUrl(env: Readonly<Record<string, string | undefined>>, homes: readonly (string | undefined)[]): string | undefined {
  for (const home of homes) { const url = home ? relayUrlHere(env, join(home, 'brain-relay', 'url')) : undefined; if (url) return url; }
  return undefined;
}

export interface ServerBrains { /** CLASH-COVERED-LINE: a free backend answers for one lost line, another than the solver's first and the solver's own in a new conversation when no other answers · a guarded file is never asked about */ coveredLine(o: ReadAsk, line: string, dead: string): Promise<Covered>; /** a free backend answers for the lost lines, another than the solver's first and the solver's own in a new conversation when no other answers */ namedLines(o: ReadAsk, lines: readonly string[]): Promise<string | null>; /** a backend other than the solver's reads the solved file · the solver's own when there is no other */ secondRead(o: ReadAsk): Promise<string | null>; brain(name: string, paths: readonly string[]): LlmResolve | null; /** one small follow-up edit for a solved merge that is red: path → new text · throws with the reason when there is none */ fixup(q: { pr: number; files: Record<string, string>; error: string; intent: string; near?: Record<string, number[]>; mainChange?: string }): Promise<Record<string, string> | null>; /** a clash asked for a brain and this server has no road to one */ noRoad(): boolean;
  /** why `brain` gave none for this name: the word a refusal carries instead of «unavailable» alone */ away(name: string, paths: readonly string[]): string; /** each backend that was off and who answered in its place */ notes(): string[]; /** gives the paid batch back */ close(): Promise<void> }
/** What this server knows of a relay backend from the policy it carries: its route, and whether each answer costs money. HQ's switch is asked of the relay itself. */
export type RelayFacts = (backend: string) => { route: string; credit: boolean } | undefined;
const policyFacts: RelayFacts = backend => { const b = liveRelayPolicy().policy.backends[backend]; return b ? { route: b.route, credit: b.billing === 'credit' } : undefined; };
/** The one piece of work a paid batch of this line is opened for. No file of security, secrets or money is ever part of it (guardedClash). */
const PAID_WORK = { goal: 'Merge both sides of one conflicted text file of a pull request so that every line of each side is kept', verb: 'merge', security4: 'none', contract: { core: [{ id: 'merge-keeps-both-sides', security4: 'none' }] } };

/** The relay's words for «this plan answers nobody now». */
const AWAY = /^(?:payer-at-cap|account-banned|disabled)$/u;
const PAID_ANSWER_TOKENS = 32_000; // not-policy: the longest answer a paid brain may write for one file, the bound the relay holds money for
/** The graph's brain names stand for the relay's backends, first name first: an answer that was refused is followed by the next backend.
 *  CLASH-THIRD-BRAIN-IS-ASKED: a backend paid per use is asked only inside a batch the relay opened with a dollar limit; one that is off is named
 *  and `relay_brain_else` answers in its place. `ownState` = the state folder this server had before the run emptied it. */
export function serverBrains(policy: SmartMergeGraphPolicy, ownState: string | undefined, env: Readonly<Record<string, string | undefined>> = process.env, facts: RelayFacts = policyFacts,
  /** the pull request, so that every paid question names it at HQ */ pr?: number): ServerBrains {
  const url = serverRelayUrl(env, [ownState, prodInstanceRoot()]), whose = `${pr ? `pr${pr}-` : ''}${process.pid}`;
  let missed = false;
  const notes: string[] = [], off = new Map<string, string>();
  let batch: Promise<{ pass: string; batch?: string } | { why: string }> | undefined;
  /** which brains really answered for a file: a full relay may give a turn to another one than was asked */
  const answered = new Map<string, Set<string>>();
  /** who wrote the latest answer for a file */
  const wrote = new Map<string, string>();
  const ask = async (backend: string, system: string, user: string, ran?: (by: string) => void, pass?: string): Promise<string> => {
    const relay = makeHqRelayProvider(backend, { url: () => url, fallback: async () => null, ...(pass ? { token: () => pass, paidOnly: true, capsuleBase: () => `clash-paid-${whose}` } : {}), log: (event, data, level) => { if (event === 'turn') ran?.(String(data.ran ?? backend)); debug.log('brain.relay', event, data, { level }); } }); let text = '';
    // The relay holds the dearest possible answer against the batch before it asks: without a length it holds a whole window ($1.50 on 12-26, more than
    // the batch). An answer is a block or the file again, so it is never longer than what was asked, with room for the brain's own thinking.
    const length = pass ? { maxTokens: Math.min(PAID_ANSWER_TOKENS, Math.ceil(user.length / 2) + PAID_ANSWER_TOKENS / 8) } : {};
    for await (const chunk of relay.chat([{ role: 'system', content: system }, { role: 'user', content: user }], { signal: AbortSignal.timeout(policy.llm.relayAnswerSec * 1000), ...length })) text += chunk; // Wait for the whole answer before it is read.
    return text;
  };
  /** One batch for one solve: the relay refuses it when the backend is off, when this server's key may not pay, or when the limit is over its own. */
  const openBatch = async (route: string): Promise<{ pass: string; batch?: string } | { why: string }> => {
    if (!(policy.llm.relayPaidBatchUsd > 0)) return { why: 'relay_paid_batch_usd gives it no money' };
    const key = keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
    if (!url || !key) return { why: 'this server has no relay key' };
    try {
      const r = await fetch(new URL(`${BRAIN_RELAY_PATH}/batch/open`, url), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(policy.llm.relayAnswerSec * 1000),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ capsule: `clash-${whose}`, route, limit: policy.llm.relayPaidBatchUsd, goals: [PAID_WORK], ...(pr ? { asker: `pr:${pr}` } : {}) }) });
      const body = await r.json().catch(() => ({})) as { pass?: string; batch?: string; error?: { code?: string; detail?: string } };
      return r.ok && body.pass?.startsWith('ebp_') ? { pass: body.pass, ...(typeof body.batch === 'string' ? { batch: body.batch } : {}) } : { why: `the relay opened no batch: ${body.error?.detail ?? body.error?.code ?? r.status}`.slice(0, 160) }; // not-policy: length of a reason
    } catch (e) { return { why: `the relay opened no batch: ${String((e as Error).message ?? e)}`.slice(0, 160) }; } // not-policy: length of a reason
  };
  const backends = (paths: readonly string[]): string[] => guardedClash(paths).length ? policy.llm.relayBrainsGuarded : policy.llm.relayBrains;
  /** a guarded list is short on purpose: its last backend answers for the names beyond it, and no other backend ever sees the file */
  const backendOf = (name: string, paths: readonly string[]): string | undefined => { const all = backends(paths), i = policy.llm.brains.indexOf(name); return i < 0 ? undefined : all[i] ?? (guardedClash(paths).length ? all.at(-1) : undefined); };
  /** The answer of `backend`, or of the one that stands in when it is off. A refusal of money or of the switch closes it for the rest of this solve. */
  const answer = async (backend: string, system: string, user: string, ran: (by: string) => void): Promise<{ text: string; model: string }> => {
    const fact = facts(backend);
    if (!fact?.credit && !off.has(backend)) try { return { text: await ask(backend, system, user, ran), model: backend }; } catch (e) {
      // CLASH-CAPPED-BRAIN-HAS-A-STAND-IN (12-26: the first plan stood at its cap for a day, and 30 of 33 tries lost their first brain): it is off for this solve
      if (!AWAY.test((e as { code?: string }).code ?? '')) throw e;
      off.set(backend, String((e as Error).message).slice(0, 160)); // not-policy: length of a reason
      if (policy.llm.relayBrainElse === backend) throw e;
    }
    if (fact?.credit && !off.has(backend)) {
      const opened = await (batch ??= openBatch(fact.route));
      if ('pass' in opened) try { return { text: await ask(backend, system, user, ran, opened.pass), model: backend }; } catch (e) {
        const code = (e as { code?: string }).code ?? '';
        if (!AWAY.test(code) && !/^paid-|^unauthorized$|^not-configured$/u.test(code)) throw e; // a slow or cut answer is that try's own failure
        off.set(backend, String((e as Error).message).slice(0, 160)); // not-policy: length of a reason
      } else off.set(backend, opened.why);
    }
    const other = policy.llm.relayBrainElse, why = `${backend} is off (${off.get(backend)})`;
    if (!other || other === backend || facts(other)?.credit) throw new Error(`${why} and no other backend stands in`);
    debug.log('smart-merge-graph', 'brain-stands-in', { backend, other, why: off.get(backend) }, { level: 'warn' });
    if (off.has(other)) throw new Error(`${why}, and ${other} too (${off.get(other)})`); // both are away: asked once each in a solve
    const text = await ask(other, system, user, ran).catch(e => { if (AWAY.test((e as { code?: string }).code ?? '')) off.set(other, String((e as Error).message).slice(0, 160)); throw e; }), note = `${why}: ${other} answered in its place`; if (!notes.includes(note)) notes.push(note);
    return { text, model: other };
  };
  /** CLASH-SAME-BRAIN-READS-IN-NEW-TALK (12-26: agy stood at its cap, codex solved, the reading fell to codex too and was thrown away as «nobody
   *  else» with nine tenths of codex's share unused; 1 of 20 answers was solved). The free backends read an answer, others first and the solver's
   *  own last. Every question is a new conversation of two messages — the reader's rules, then the lines with both sides — so nothing of the
   *  solving talk is in it. A backend that is away is passed over; the row names who read, and says so when it is the solver's. */
  const reader = (path: string, what: string, own: (backend: string) => boolean, solver: string | undefined): ((system: string, user: string) => Promise<string>) | undefined => {
    const free = backends([path]).filter(x => !facts(x)?.credit), order = [...free.filter(x => !own(x)), ...free.filter(own)];
    if (!solver || !order.length) return undefined;
    return async (system, user) => {
      for (const backend of order) {
        if (off.has(backend)) continue;
        let by = backend;
        try {
          const text = await ask(backend, system, user, x => { by = x; });
          const note = `${path}: ${by} read ${what}${own(by) ? ' in a new conversation, the same as the solver' : ''}`;
          if (!notes.includes(note)) notes.push(note);
          return text;
        } catch (e) {
          if (!AWAY.test((e as { code?: string }).code ?? '')) throw e; // a slow or cut answer is that reading's own failure
          off.set(backend, String((e as Error).message).slice(0, 160)); // not-policy: length of a reason
        }
      }
      throw new Error(`${NOBODY_ELSE}: every free backend is off (${[...off.values()].join(' · ')})`);
    };
  };
  return {
    noRoad: () => missed,
    notes: () => [...notes],
    away: (name, paths) => !backendOf(name, paths) ? `unavailable: relay_brains names no backend for «${name}»` : `unavailable: this server has no address of the relay for ${backendOf(name, paths)}`,
    async close() {
      const opened = await batch?.catch(() => undefined);
      if (!url || !opened || !('pass' in opened)) return;
      notes.push(`paid batch ${opened.batch ?? 'without a name'}: at most $${policy.llm.relayPaidBatchUsd}, counted by the relay`);
      try { await fetch(new URL(`${BRAIN_RELAY_PATH}/batch/close`, url), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${opened.pass}`, 'content-type': 'application/json' }, body: JSON.stringify({ capsule: `clash-${whose}` }) }); } // not-policy: half a minute to give a pass back
      catch (e) { debug.log('smart-merge-graph', 'paid-batch-not-closed', { err: String(e) }, { level: 'warn' }); } // the pass ends by itself with its time
    },
    async namedLines(o, lines) {
      if (guardedClash([o.path]).length) return 'a guarded file keeps every line';
      const solver = backendOf(o.solver, [o.path]);
      return namedLinesRead(o, lines, reader(o.path, 'the lost lines', x => x === solver || !!answered.get(o.path)?.has(x), solver));
    },
    async coveredLine(o, line, dead) {
      if (guardedClash([o.path]).length) return { ok: false, why: 'a guarded file keeps every line' };
      // another brain than the one that wrote this answer judges it first; a brain whose own earlier answer was refused counts as another
      const solver = wrote.get(o.path) ?? backendOf(o.solver, [o.path]);
      return coveredLineRead(o, line, dead, reader(o.path, 'the line that would go', x => x === solver, solver));
    },
    secondRead(o) {
      // a reading costs no money: the backends paid per use are solvers only
      const all = backends([o.path]).filter(x => !facts(x)?.credit), solver = backendOf(o.solver, [o.path]), own = (x: string) => x === solver || !!answered.get(o.path)?.has(x); // a stand-in that solved it reads last too
      return secondRead({ ...o, guarded: guardedClash([o.path]).length > 0 }, [...all.filter(x => !own(x)), ...all.filter(own)].map(x => (system, user) => ask(x, system, user)));
    },
    // CLASH-FOLLOW-UP-ON-THE-SERVER: the follow-up edit is asked through the relay, of the first backend that costs no money. A file of security,
    // secrets, money or deletion is not shown and not edited: its red goes to a person as before.
    async fixup(q) {
      const open = Object.fromEntries(Object.entries(q.files).filter(([f]) => !guardedClash([f]).length));
      if (!Object.keys(open).length) throw new Error('every file of this red is guarded: no follow-up edit is written for it');
      if (!url) { missed = true; throw new Error('this server has no address of the relay'); }
      const backend = policy.llm.relayBrains.find(x => !facts(x)?.credit);
      if (!backend) throw new Error('relay_brains names no backend that costs no money');
      // what main changed is shown too, and a guarded file's part of it is cut out: the branch may import such a file, and its lines never go to a brain here
      const mainChange = q.mainChange ? diffWithout(q.mainChange, f => guardedClash([f]).length > 0) : '';
      const { text } = await answer(backend, FIXUP_SYSTEM, fixupAsk({ ...q, files: open, mainChange }), () => undefined);
      const edits = readEdits(text);
      if (!edits) throw new Error(`the answer holds no edit that can be read: ${text.trim().slice(0, 200)}`); // not-policy: length of a shown answer
      if (!edits.length) throw new Error('the brain wrote no edit: it sees no small change that keeps every test as it is');
      const put = applyEdits(open, edits);
      if (!put.ok) throw new Error(put.why);
      return put.files;
    },
    brain(name, paths) {
      const backend = backendOf(name, paths);
      if (!backend) return null;
      if (!url) { missed = true; return null; }
      return doorResolveWith(policy, { complete: (system, user) => answer(backend, system, user, by => { const file = paths[0]!; answered.set(file, (answered.get(file) ?? new Set()).add(by)); wrote.set(file, by); }) });
    },
  };
}
