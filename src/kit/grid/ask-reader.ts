// GRID-CAPTAIN-ASKS-A-READER: the reader policy is shared by the asker and the verdict.
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { readVerdict, type CompanyOf, type OpenLine, type ReadVerdict, type ReaderEnd } from './reader.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../ops-values/reader.js';
import { liveBrainDoor, liveDoorIo, thisHost, type BrainCandidate, type BrainChoice, type DoorIo } from '../brain-door/index.js';
import { catalogRoute } from '../resource-facts/llm-catalog.js';
import { liveRoleLlmDeps } from '../../loop-agent/role-llm.js';
import { acpLlmPoolFor } from '../../llm/acp-llm/pool-registry.js';
import { oneoffStoreName } from '../../llm/acp-llm/pool.js';
import { answeredProvider } from '../elan-organ/union-relay.js';

export interface ReaderDaily { questions: number; agreed: number; objected: number; unread: number; noted?: number; charsIn: number; charsOut: number }
/** The chunk book owns the counters; unreported token counts remain unknown. */
export function countReader(book: { readerDaily?: Record<string, Record<string, ReaderDaily>> }, q: ReaderQuestion, at: number, event: ReaderEvent): void {
  const maker = event.kind === 'answer' ? [...new Set((event.end?.answeredBy ?? []).map(b => answeredProvider(b)).filter((x): x is string => !!x))].join(',') || 'unknown' : event.maker;
  const days = book.readerDaily ??= {}, day = days[new Date(at).toISOString().slice(0, 10)] ??= {};
  const row = day[maker] ??= { questions: 0, agreed: 0, objected: 0, unread: 0, charsIn: 0, charsOut: 0 };
  if (event.kind === 'question') { row.questions++; row.charsIn += event.chars; }
  else {
    const notes = notesOnlyMakers();
    const actual = (event.end?.answeredBy ?? []).map(b => answeredProvider(b));
    if (notes && actual.some(m => m && notesOnlyMaker(m, notes))) row.noted = (row.noted ?? 0) + 1;
    else { const verdict = readVerdict(event.end ?? null, q.envelope, q.open, q.makers, b => answeredProvider(b), q.partLists === true, q.makerSessions).verdict; row[verdict]++; }
    row.charsOut += event.chars;
  }
}

export interface ReaderOutside {
  readonly door: ReturnType<typeof liveBrainDoor>;
  readonly facts: ReturnType<DoorIo['buildFacts']>;
  readonly now: number;
  readonly run: (choice: Extract<BrainChoice, { ok: true }>, question: ReaderQuestion) => Promise<ReaderEnd>;
}
/** A place of a process that ended without giving it back is free again; else two crashes would end all reading. */
export function takeSlot(slot: string, pid = process.pid): boolean {
  for (const again of [false, true]) {
    try { mkdirSync(slot); writeFileSync(join(slot, 'pid'), String(pid)); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (again) return false;
    let gone = false;
    try { process.kill(Number(readFileSync(join(slot, 'pid'), 'utf8')) || NaN, 0); }
    catch (error) {
      // No pid yet: its taker may be between the two writes, so only an old place counts as left.
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') gone = true;
      else try { gone = (error as NodeJS.ErrnoException).code !== 'EPERM' && Date.now() - statSync(slot).mtimeMs > 60_000; } catch { gone = true; }
    }
    if (!gone) return false;
    // Only one of two that see it can move it away.
    const old = `${slot}.left-${randomUUID()}`; try { renameSync(slot, old); } catch { return false; }
    rmSync(old, { recursive: true, force: true });
  }
  return false;
}
/** The pool was measured with the default login, the only one this text client has. */
const defaultLogin = (row: object): boolean => { const seen = (row as { quotaObservations?: readonly { account?: string }[] }).quotaObservations; return !!seen?.length && seen.every(q => q.account === 'default'); };
/** HQ picks only a measured subscription and makes exactly one text turn. */
export type ReaderEvent = { readonly kind: 'question' | 'answer'; readonly maker: string; readonly chars: number; readonly end?: ReaderEnd };
export function liveReader(root: string, question: ReaderQuestion, outside?: ReaderOutside, observe?: (event: ReaderEvent) => void): (() => Promise<ReaderEnd>) | null {
  const rules = readerRules(), door = outside?.door ?? liveBrainDoor(), { policy } = door.policy();
  if (!rules || !policy || !question.makers.length || question.makers.includes('?')) return null;
  const now = outside?.now ?? Date.now(), facts = outside?.facts ?? liveDoorIo().buildFacts(policy, now), reviews = door.candidatesFor('review');
  // Reading is a review; a maker with no route of its own there is asked as for other work.
  const candidates = [...reviews.map(c => ({ role: 'review', c })), ...door.candidatesFor('implement').filter(c => !reviews.some(r => r.provider === c.provider)).map(c => ({ role: 'implement', c }))];
  // Reading is a review: a notes-only maker is never asked, also when nobody else is free. The piece then stays unread until the next round.
  for (const maker of rules.makers.filter(m => !notesOnlyMaker(m, rules.notes) && !(question.excludedMakers ?? []).some(n => n === m || notesOnlyMaker(n, [m])))) {
    const limit = rules.limits[maker] ?? 0;
    for (const { role, c: candidate } of candidates.filter(({ c }) => c.billing === 'subscription' && !c.relayOnly && !c.unresolved && (c.provider === maker || notesOnlyMaker(c.provider, [maker])))) {
      // A subscription with several pools is measured by pool: the pool of this model counts, and another one that is used up does not close it.
      const rows = facts.usage.filter(u => u.provider === candidate.provider && (u.account === 'default' || !!candidate.pool && u.account === candidate.pool && defaultLogin(u)));
      const allLogins = facts.logins?.filter(l => l.provider === candidate.provider) ?? [];
      const logins = allLogins.filter(l => l.account === 'default');
      // This text client uses the default login; do not infer that a different login pays for it.
      if ((allLogins.length && !logins.length) || logins.length > 1 || (candidate.accounts.length && !candidate.accounts.includes('default'))) continue;
      const stale = policy.staleAfterMin * 60_000;
      if (logins.length ? logins.some(l => l.observedAtMs > now || now - l.observedAtMs > stale) : rows.some(r => r.observedAtMs === undefined || r.observedAtMs > now || now - r.observedAtMs > stale)) continue;
      const windows = logins.length ? logins[0]!.windows.map(w => w.usedPercent) : rows.map(r => r.status === 'ok' ? r.usedPercent : null);
      if (!windows.length || windows.some(n => n === null || !Number.isFinite(n) || n < 0 || n >= limit)) continue;
      // The line of use in the policy is the whole rule: a fast week alone does not stop the few short questions of a chunk.
      const choice = door.ask({ role, host: thisHost(), candidates: [{ ...candidate, accounts: candidate.accounts.length ? ['default'] : [] }], quiet: true });
      if (!choice.ok || choice.billing !== 'subscription' || (choice.account && choice.account !== 'default')) continue;
      const slots = join(root, 'loop-agents', 'grid', 'reader-slots');
      mkdirSync(slots, { recursive: true });
      let held: string | null = null;
      for (let i = 0; i < rules.concurrent; i++) {
        const slot = join(slots, String(i));
        if (takeSlot(slot)) { held = slot; break; }
      }
      if (!held) return null;
      const slot = held;
      return async () => { try {
        observe?.({ kind: 'question', maker, chars: question.text.length });
        const end = await (outside ? outside.run(choice, question) : askLiveReader(door, candidate, choice, question));
        observe?.({ kind: 'answer', maker, chars: (end.reply ?? '').length + end.summary.length, end });
        return end;
      } finally { rmSync(slot, { recursive: true, force: true }); } };
    }
  }
  return null;
}

export function readerTurn(deps: Pick<ReturnType<typeof liveRoleLlmDeps>, 'stream'>, provider: unknown, model: string, text: string, evidence?: { answer?: { provider: string; model: string; sessionId: string } }): Promise<string> {
  // One question means one turn: streamLLM otherwise automatically continues a length-limited answer.
  let selected = false;
  return deps.stream([{ role: 'user', content: redactSecretText(text) }], { provider, model, maxTokensExplicit: true, usageSite: 'grid:reader', ...(evidence ? { onResolvedProvider: (provider: string, actualModel: string) => { if (!selected) { selected = true; return; } evidence.answer = provider.startsWith('acp:') ? undefined : { provider, model: actualModel, sessionId: randomUUID() }; }, onUnnamedAnswer: () => { evidence.answer = undefined; }, onAnswerSession: (provider: string, actualModel: string, sessionId: string) => { evidence.answer = { provider, model: actualModel, sessionId }; }, onAnswer: (provider: string, actualModel: string, sessionId: string) => { evidence.answer = { provider, model: actualModel, sessionId }; } } : {}) });
}

/** READER-OPENS-IN-ITS-OWN-STORE (12-31): each round of the green line is a new process. It loaded the 78,000 conversations of the person's store before its first
 *  question: 8 to 17 s when measured, over the 30 s limit on a full computer. 168 rounds in five days failed so, and their next question with «not available». */
export function readerProvider(deps: Pick<ReturnType<typeof liveRoleLlmDeps>, 'provider'>, route: { readonly provider: string; readonly modelId: string }): unknown {
  const store = route.provider === 'agy' ? oneoffStoreName() : null;
  if (store) acpLlmPoolFor('agy').keepStore(store);
  return deps.provider(route.provider, route.modelId);
}

async function askLiveReader(door: ReturnType<typeof liveBrainDoor>, candidate: BrainCandidate, choice: Extract<BrainChoice, { ok: true }>, q: ReaderQuestion): Promise<ReaderEnd> {
  try {
    const route = catalogRoute(candidate.id), deps = liveRoleLlmDeps();
    const provider = readerProvider(deps, route);
    if (!provider) throw new Error('reader is not available');
    const evidence: { answer?: { provider: string; model: string; sessionId: string } } = {};
    const reply = await readerTurn(deps, provider, route.modelId, q.text, evidence);
    if (!reply.trim()) throw new Error('reader returned no answer');
    door.report({ candidate: { id: choice.id, provider: choice.provider, account: choice.account }, result: { ok: true }, consumer: 'grid:reader' });
    return { state: 'done', summary: '', reply: redactSecretText(reply), ...(evidence.answer ? { sessionId: evidence.answer.sessionId, answeredBy: [{ provider: evidence.answer.provider, model: evidence.answer.model }] } : {}) };
  } catch (error) {
    door.report({ candidate: { id: choice.id, provider: choice.provider, account: choice.account }, result: { ok: false, error: String(error) }, consumer: 'grid:reader' });
    throw error;
  }
}

interface GridReaderPolicy { grid?: { notes_only?: unknown; reader_question_chars?: unknown; reader_makers?: unknown; reader_limits?: unknown; reader_questions_at_once?: unknown; reader_tries?: unknown; reader_wait_min?: unknown } }
const readerPolicy = (): GridReaderPolicy =>
  withOpsValues('fleet-conductor.yaml', parse(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8'))) as GridReaderPolicy;

export interface ReaderRules { readonly makers: readonly string[]; readonly notes: readonly string[]; readonly limits: Readonly<Record<string, number>>; readonly concurrent: number; readonly tries: number }
/** A malformed rule is a refusal, never a reason to use another payer. */
export function readerRules(): ReaderRules | null {
  try {
    const p = readerPolicy().grid, list = (x: unknown) => typeof x === 'string' ? x.split(',').map(s => s.trim()).filter(Boolean) : [];
    const makers = list(p?.reader_makers), notes = list(p?.notes_only), limits = p?.reader_limits as Record<string, unknown> | undefined;
    const concurrent = p?.reader_questions_at_once, tries = p?.reader_tries;
    if (!makers.length || !notes.length || !limits || !makers.every(m => typeof limits[m] === 'number' && Number.isFinite(limits[m]) && (limits[m] as number) > 0 && (limits[m] as number) <= 100) || typeof concurrent !== 'number' || !Number.isSafeInteger(concurrent) || concurrent < 1 || typeof tries !== 'number' || !Number.isSafeInteger(tries) || tries < 1) return null;
    return { makers, notes, limits: limits as Record<string, number>, concurrent, tries };
  } catch { return null; }
}

/** How long a captain waits for its last answers · 0 when the policy cannot be read. */
export function readerWaitMs(): number {
  try { const n = readerPolicy().grid?.reader_wait_min; return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n * 60_000 : 0; } catch { return 0; }
}
/** HQ says so while its reading places are taken: this question still comes to its turn. */
export const READER_BUSY = 'The readers of HQ are busy with other questions.';
/** HQ wrote this over an earlier «nobody is free»: the answer is on its way. */
export const READER_ASKED = 'HQ asks a reader now.';
export function readersBusy(root: string): boolean {
  const rules = readerRules(), slots = join(root, 'loop-agents', 'grid', 'reader-slots');
  return !!rules && Array.from({ length: rules.concurrent }, (_, i) => existsSync(join(slots, String(i)))).every(Boolean);
}
/** The captain still gets an answer: HQ has not looked yet, asks now, or asks when a place is free. «Nobody can read» counts for its first rounds only. */
export function answerComes(dir: string, envelope: string, head: string, early = false): boolean {
  const at = (kind: string) => join(dir, 'ask', `${envelope}-${head}${kind}.json`);
  if (!existsSync(at('')) || existsSync(at('.answer'))) return false;
  try { const { reason } = JSON.parse(readFileSync(at('.status'), 'utf8')) as { reason?: unknown }; return early || reason === READER_BUSY || reason === READER_ASKED; } catch { return true; }
}

/** null means the policy could not be read; no agreement is safe in that case. */
export function notesOnlyMakers(): readonly string[] | null {
  try {
    const p = readerPolicy();
    const value = p.grid?.notes_only;
    const list = typeof value === 'string' ? value.split(',').map(x => x.trim()) : value;
    return Array.isArray(list) && list.length > 0 && list.every(x => typeof x === 'string' && x.length > 0) ? list : null;
  } catch { return null; }
}

/** A missing or malformed limit is not permission to send an unbounded question. */
export function readerQuestionLimit(): number | null {
  try {
    const p = readerPolicy();
    const n = p.grid?.reader_question_chars;
    return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

/** A durable question is named by both the piece and the exact commit it describes. */
export interface ReaderQuestion { readonly envelope: string; readonly head: string; readonly makers: readonly string[]; readonly makerSessions?: readonly string[]; readonly excludedMakers?: readonly string[]; readonly open: readonly OpenLine[]; readonly text: string; readonly partLists?: true }

/** A short, ordinary reader turn used to propose a counterfactual product line for a scene-only cell. */
export interface BreakProposal { readonly file: string; readonly from: string; readonly to: string }
const BREAK_QUESTION_CHARS = 120_000;
const BREAK_QUESTION_SKIP = /(?:^|\/)(?:test|tests|__tests__|fixture|fixtures|generated|gen)(?:\/|$)|\.(?:test|spec|generated)\./iu;
export function breakProposalQuestion(rows: readonly { readonly id: string; readonly text: string }[], _scene: string, productFiles: readonly { readonly file: string; readonly text: string }[]): string {
  let used = 0; const shown: string[] = [], cut: string[] = [];
  for (const file of productFiles) {
    if (BREAK_QUESTION_SKIP.test(file.file) || /(?:^|\/)src\/ux-sim\//u.test(file.file)) { cut.push(file.file); continue; }
    const piece = `// ${file.file}\n${file.text}`;
    if (used + piece.length > BREAK_QUESTION_CHARS) { cut.push(file.file); continue; }
    shown.push(piece); used += piece.length;
  }
  return ['Find one product line whose removal would make this promise fail.',
    'Return JSON only: {"breaks":[{"file":"...","from":"exact text","to":"replacement"}]} or {"breaks":[]}.',
    'Never choose a scene, test, comment, message text, type, permission, secret, deletion, money or customer-data line.',
    'PROMISE ROWS:', rows.map(r => `${r.id}: ${r.text}`).join('\n'),
    'SCENE: omitted from this question by policy.', 'REACHED PRODUCT FILES (direct imports first):', shown.join('\n\n'),
    ...(cut.length ? [`FILES CUT OR OMITTED (names only): ${[...new Set(cut)].join(', ')}`] : [])].join('\n\n');
}
export function parseBreakProposal(text: string): BreakProposal[] | null {
  try {
    const value = JSON.parse(text.match(/\{[\s\S]*\}/u)?.[0] ?? '');
    if (!Array.isArray(value.breaks) || value.breaks.length > 3) return null; // not-policy: the proof contract caps a proposal at three lines
    if (value.breaks.length === 0) return [];
    if (value.breaks.some((b: unknown) => !b || typeof b !== 'object' || typeof (b as BreakProposal).file !== 'string' || typeof (b as BreakProposal).from !== 'string' || typeof (b as BreakProposal).to !== 'string')) return null;
    return value.breaks as BreakProposal[];
  } catch { return null; }
}
export function writeReaderQuestion(dir: string, q: ReaderQuestion): string | null {
  if (!/^[0-9a-f]{64}$/u.test(q.envelope) || !/^[0-9a-f]{40}$/u.test(q.head)) return 'the piece or commit is not valid';
  const limit = readerQuestionLimit(), text = redactSecretText(q.text);
  if (limit === null || text.length > limit) return limit === null ? 'the question limit is unavailable' : 'the question is longer than the limit';
  const folder = join(dir, 'ask'), file = join(folder, `${q.envelope}-${q.head}.json`);
  mkdirSync(folder, { recursive: true });
  if (!existsSync(file)) {
    const tmp = join(folder, `.question-${randomUUID()}`);
    try {
      writeFileSync(tmp, JSON.stringify({ ...q, text, open: q.open.map(x => ({ ...x, by: redactSecretText(x.by) })) }), { flag: 'wx' });
      try { linkSync(tmp, file); } catch (error) { if (!existsSync(file)) throw error; }
    } finally { if (existsSync(tmp)) unlinkSync(tmp); }
  }
  return null;
}

/** The brain door names the subscription payer, while the policy names the maker. */
export function notesOnlyMaker(maker: string, notes: readonly string[]): boolean {
  return notes.includes(maker) || maker === 'zai' && notes.includes('glm');
}

/** An answer is bound to the exact piece and head the captain still has. */
export function readerAnswer(dir: string, envelope: string, head: string, open: readonly OpenLine[], makers: readonly string[], companyOf: CompanyOf, partLists = false, makerSessions: readonly string[] = []): (ReadVerdict & { models: readonly string[] }) | null {
  if (!/^[0-9a-f]{64}$/u.test(envelope) || !/^[0-9a-f]{40}$/u.test(head)) return null;
  try {
    const a = JSON.parse(readFileSync(join(dir, 'ask', `${envelope}-${head}.answer.json`), 'utf8')) as { envelope?: unknown; head?: unknown; end?: ReaderEnd };
    if (a.envelope !== envelope || a.head !== head || !a.end || typeof a.end.state !== 'string' || typeof a.end.summary !== 'string' || (a.end.reply !== undefined && typeof a.end.reply !== 'string') || !Array.isArray(a.end.answeredBy) || !a.end.answeredBy.every(b => b && typeof b.provider === 'string' && typeof b.model === 'string')) return null;
    return { ...readVerdict(a.end, envelope, open, makers, companyOf, partLists, makerSessions), models: [...new Set(a.end.answeredBy.map(b => redactSecretText(b.model)))] };
  } catch { return null; }
}

/** Copy only a bounded question for the last commit that HQ actually kept. */
export function rememberReaderQuestions(book: { questions?: Record<string, ReaderQuestion>; kept?: Record<string, string[]> }, questions: readonly ReaderQuestion[], last: (id: string) => string | undefined): boolean {
  const limit = readerQuestionLimit(); if (limit === null) return false;
  let changed = false;
  for (const q of questions) {
    if (!q || typeof q.envelope !== 'string' || !/^[0-9a-f]{64}$/u.test(q.envelope) || typeof q.head !== 'string' || !/^[0-9a-f]{40}$/u.test(q.head) || last(q.envelope) !== q.head || !book.kept?.[q.envelope]?.includes(q.head)) continue;
    if (typeof q.text !== 'string' || q.text.length > limit || !Array.isArray(q.makers) || !q.makers.every(m => typeof m === 'string') || !Array.isArray(q.open) || !q.open.every(x => x && typeof x.id === 'string' && typeof x.by === 'string')) continue;
    const key = `${q.envelope}-${q.head}`; if (book.questions?.[key]) continue;
    (book.questions ??= {})[key] = { ...q, text: redactSecretText(q.text), open: q.open.map(x => ({ ...x, by: redactSecretText(x.by) })) }; changed = true;
  }
  return changed;
}
