// The queue and mail-arrival policy share the same authority pack.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const REPO = resolve(import.meta.dir, '../../..');

export type AnswerDoor = 'hand-resolve' | 'writer-check' | 'block-table';
export interface AnswerRule {
  readonly id: string; readonly causes: readonly string[]; readonly jevWords: readonly string[]; readonly door: AnswerDoor; readonly text?: string; readonly key?: string;
  /** DEPENDENCY-WAIT-PARK: the ✋ `reason:` codes this rule answers (structured · after `cause`). */
  readonly reasons?: readonly string[];
  /** hand-resolve with a hold: the owner = the seat named by the ✋ ref `<ref>:<SEAT>`, else `else` · deadline = now + deadlineMin. */
  readonly owner?: { readonly ref: string; readonly else: string }; readonly deadlineMin?: number;
  /** One «확인 요청» mail to the owner — one per (owner · rule) per `everyMin` window (the same family is bundled). */
  readonly notify?: { readonly everyMin: number; readonly text: string };
}
export interface MailQueuePack {
  readonly recipients: readonly string[];
  readonly actor: string;
  /** Old actor addresses (pack `actor_aliases` · COS-RENAME 11-30): their rows in the queue are the actor's own — never triaged. */
  readonly actorAliases: readonly string[];
  readonly answers: readonly AnswerRule[];
  readonly closeReasons: ReadonlySet<string>;
  readonly foldReasons: ReadonlySet<string>;
  readonly briefReasons: ReadonlySet<string>;
  readonly passReasons: ReadonlySet<string>;
  readonly jev: { readonly site: string; readonly minProbability: number; readonly words: Readonly<Record<string, string>>; readonly route: Readonly<Record<string, 'brief' | 'fold'>> };
  readonly answerRules: ReadonlySet<string>;
  readonly brief: { readonly space: string; readonly role: string; readonly recommend: Readonly<Record<string, string>> };
  readonly card: { readonly kind: string; readonly top: number };
  /** COS-BATCH-OP-INBOUND: `excludeSources` = ceo-request surfaces another reader digests (claude-code = the Claude OP's own turns). */
  readonly crown: { readonly space: string; readonly lookbackH: number; readonly excludeSources: ReadonlySet<string> } | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()) : []);
const up = (s: string): string => s.trim().toUpperCase();

/** Parse the pack (errors are loud — a refused pack is an observe error, the shell reports subject-lost after 3). */
export function parseMailQueuePack(text: string): { pack: MailQueuePack | null; errors: string[] } {
  const errors: string[] = [];
  let j: unknown;
  try { j = parseYaml(text); } catch (e) { return { pack: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(j)) return { pack: null, errors: ['pack is not a mapping'] };
  const recipients = strs(j.recipients).map(up);
  if (!recipients.length) errors.push('recipients: at least one seat');
  const actor = typeof j.actor === 'string' ? up(j.actor) : '';
  // LOOP-TAB-PARITY: the actor's own address may be a recipient (its open ✋ only) — but never the only one
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/u.test(actor) || (recipients.length > 0 && recipients.every(r => r === actor))) errors.push('actor: a mail address, and at least one recipient other than it (handled-by)');
  const actorAliases = strs(j.actor_aliases).map(up);
  for (const a of actorAliases) if (!/^[A-Z][A-Z0-9_-]{0,63}$/u.test(a) || recipients.includes(a) || a === actor) errors.push(`actor_aliases: ${a} is not an old address of the actor`);
  const answers: AnswerRule[] = [];
  for (const [i, raw] of (Array.isArray(j.answers) ? j.answers : []).entries()) {
    if (!isObj(raw)) { errors.push(`answers[${i}]: not a mapping`); continue; }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const when = isObj(raw.when) ? raw.when : {};
    const door = raw.door as AnswerDoor;
    if (!/^[a-z][a-z0-9-]*$/u.test(id)) { errors.push(`answers[${i}].id`); continue; }
    if (!['hand-resolve', 'writer-check', 'block-table'].includes(String(door))) { errors.push(`answers ${id}: door must be hand-resolve | writer-check | block-table`); continue; }
    if (door === 'hand-resolve' && !(typeof raw.text === 'string' && raw.text.trim())) errors.push(`answers ${id}: hand-resolve needs text`);
    if (door === 'block-table' && !(typeof raw.key === 'string' && raw.key.trim())) errors.push(`answers ${id}: block-table needs key`);
    const causes = strs(when.cause); const jevWords = strs(when.jev); const reasons = strs(when.reason).map(up);
    if (!causes.length && !jevWords.length && !reasons.length) errors.push(`answers ${id}: when needs cause | reason | jev (structured only)`);
    const ow = isObj(raw.owner) ? raw.owner : null;
    const owner = ow && typeof ow.ref === 'string' && /^[a-z][a-z0-9-]*$/u.test(ow.ref) && typeof ow.else === 'string' && /^[A-Z][A-Z0-9_-]{0,63}$/u.test(up(ow.else)) ? { ref: ow.ref, else: up(ow.else) } : null;
    if (ow && !owner) errors.push(`answers ${id}: owner needs { ref: <ref-prefix>, else: <SEAT> }`);
    const dl = typeof raw.deadline_min === 'number' && raw.deadline_min > 0 && raw.deadline_min <= 24 * 60 ? raw.deadline_min : null;
    if ((owner && dl === null) || (!owner && raw.deadline_min !== undefined)) errors.push(`answers ${id}: owner and deadline_min go together`);
    if (owner && door !== 'hand-resolve') errors.push(`answers ${id}: owner needs door hand-resolve`);
    const nt = isObj(raw.notify) ? raw.notify : null;
    const notify = nt && typeof nt.every_min === 'number' && nt.every_min > 0 && typeof nt.text === 'string' && nt.text.trim() ? { everyMin: nt.every_min, text: nt.text.trim() } : null;
    if (nt && (!notify || !owner)) errors.push(`answers ${id}: notify needs { every_min, text } and an owner`);
    answers.push({ id, causes, jevWords, door, ...(typeof raw.text === 'string' ? { text: raw.text.trim() } : {}), ...(typeof raw.key === 'string' ? { key: raw.key.trim() } : {}),
      ...(reasons.length ? { reasons } : {}), ...(owner && dl !== null ? { owner, deadlineMin: dl } : {}), ...(notify ? { notify } : {}) });
  }
  const jev = isObj(j.jev) ? j.jev : {};
  const words: Record<string, string> = {};
  if (isObj(jev.words)) for (const [k, v] of Object.entries(jev.words)) if (typeof v === 'string' && v.trim()) words[k] = v.trim();
  if (!Object.keys(words).length) errors.push('jev.words: at least one word');
  const route: Record<string, 'brief' | 'fold'> = {};
  if (isObj(jev.route)) for (const [k, v] of Object.entries(jev.route)) { if (v === 'brief' || v === 'fold') route[k] = v; else errors.push(`jev.route.${k}: brief | fold`); }
  for (const w of Object.keys(words)) if (!route[w] && !answers.some(a => a.jevWords.includes(w))) errors.push(`jev word ${w}: neither an answer rule nor a route`);
  const mp = typeof jev.min_probability === 'number' && jev.min_probability > 0 && jev.min_probability <= 1 ? jev.min_probability : NaN;
  if (Number.isNaN(mp)) errors.push('jev.min_probability: (0, 1]');
  const au = isObj(j.authority) ? j.authority : {};
  const answerRules = new Set(strs(au.answer_rules));
  for (const r of answerRules) if (!answers.some(a => a.id === r)) errors.push(`authority.answer_rules: ${r} is not an answer rule`);
  const br = isObj(j.brief) ? j.brief : {};
  const recommend: Record<string, string> = {};
  if (isObj(br.recommend)) for (const [k, v] of Object.entries(br.recommend)) if (typeof v === 'string') recommend[k] = v.trim();
  const card = isObj(j.card) ? j.card : {};
  const cd = isObj(j.crown_digest) ? j.crown_digest : null;
  const pack: MailQueuePack = {
    recipients, actor, actorAliases, answers,
    closeReasons: new Set(strs(j.close_reasons)), foldReasons: new Set(strs(j.fold_reasons)), briefReasons: new Set(strs(j.brief_reasons)), passReasons: new Set(strs(j.pass_reasons)),
    jev: { site: typeof jev.site === 'string' ? jev.site.trim() : '', minProbability: mp, words, route },
    answerRules,
    brief: { space: typeof br.space === 'string' ? up(br.space) : 'HQ', role: typeof br.role === 'string' ? br.role.trim() : 'coordinator', recommend },
    card: { kind: typeof card.kind === 'string' ? card.kind.trim() : 'info', top: typeof card.top === 'number' && card.top > 0 ? Math.floor(card.top) : 12 },
    crown: cd ? { space: typeof cd.space === 'string' ? up(cd.space) : 'OP', lookbackH: typeof cd.lookback_h === 'number' && cd.lookback_h > 0 ? cd.lookback_h : 2,
      excludeSources: new Set(strs(cd.exclude_sources).map(x => x.toLowerCase())) } : null,
  };
  if (!pack.jev.site) errors.push('jev.site: a kit/jev-decide site id');
  return { pack: errors.length ? null : pack, errors };
}

/** The pack name of an agent on this kind: agent.yaml `mail_queue.pack`, else its id → graphs/policies/<name>.yaml. */
export function packNameOf(id: string, defsRoot = join(REPO, 'graphs', 'loop-agents')): string {
  try {
    const doc = parseYaml(readFileSync(join(defsRoot, id, 'agent.yaml'), 'utf8')) as { mail_queue?: { pack?: unknown } } | null;
    const n = doc?.mail_queue?.pack;
    return typeof n === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(n) ? n : id;
  } catch { return id; }
}

/** For sims and tests: the pack shipped in this tree. */
export const shippedPackPath = (name = 'steward-mail-queue'): string => join(REPO, 'graphs', 'policies', `${name}.yaml`);
export const readShippedPack = (name?: string): MailQueuePack => {
  const p = shippedPackPath(name);
  if (!existsSync(p)) throw new Error(`no ${p}`);
  const r = parseMailQueuePack(readFileSync(p, 'utf8'));
  if (!r.pack) throw new Error(r.errors.join(' · '));
  return r.pack;
};

let causesCache: { key: string; v: { recipients: ReadonlySet<string>; causes: ReadonlySet<string>; reasons: ReadonlySet<string> } } | null = null;
/** The ✋ causes the shipped pack answers inside its authority (steward-mail.ts fixedAnswerHand · arrival routing) — cached by mtime.
 *  Unreadable / refused pack → nothing (the ✋ wakes as before). */
export function fixedAnswerCauses(name = 'steward-mail-queue'): { recipients: ReadonlySet<string>; causes: ReadonlySet<string>; reasons: ReadonlySet<string> } {
  const p = shippedPackPath(name);
  let key = '-';
  try { key = String(statSync(p).mtimeMs); } catch { return { recipients: new Set(), causes: new Set(), reasons: new Set() }; }
  if (causesCache?.key === `${p}@${key}`) return causesCache.v;
  const r = parseMailQueuePack(readFileSync(p, 'utf8'));
  const v = r.pack
    ? { recipients: new Set(r.pack.recipients), causes: new Set(r.pack.answers.filter(a => r.pack!.answerRules.has(a.id)).flatMap(a => a.causes)),
      // COS 문: a ✋ whose reason has a fixed answer (dependency-wait) rides record-only at arrival like a fixed cause
      reasons: new Set(r.pack.answers.filter(a => r.pack!.answerRules.has(a.id)).flatMap(a => a.reasons ?? [])) }
    : { recipients: new Set<string>(), causes: new Set<string>(), reasons: new Set<string>() };
  causesCache = { key: `${p}@${key}`, v };
  return v;
}
