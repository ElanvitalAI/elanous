// COPILOT-GOAL-CONDUCTOR — pure verbs of graphs/work/copilot-goal.yaml (numbers: graphs/policies/copilot-goal.yaml).
//   clarify     prompt ⊕ parser: goal ⊕ world facts → done-when checks · deliverable · constraints · questions (asked ONCE)
//   plan        prompt ⊕ parser ⊕ planProblems: parts with kind · depends_on · the checks each part answers for
//   assign      assignParts: body by supply (eln usage windows) × fit (prior ⊕ measured outcomes) × load · failed bodies skipped
//   receipt     diffSnapshots: the folder before/after a part (git or not) — the receipt's artifacts come from here, never a claim
//   parity      parityVerdict: mixed vs all-Elanous on the same goal set
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { CopilotBodyId, CopilotCheck, CopilotPart, CopilotVia } from './events.js';
import { COPILOT_BODIES } from './events.js';
import { unsafePath } from './entry.js';
import { compileFleetPattern } from './fleet-patterns.js';

export const COPILOT_GOAL_GRAPH_PATH = resolve(import.meta.dir, '../../graphs/work/copilot-goal.yaml');
export const COPILOT_GOAL_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/copilot-goal.yaml');

export interface CopilotBodyPolicy { readonly via: CopilotVia; readonly supply: string | null; readonly bin: string | null; readonly fit: Readonly<Record<string, number>> }

export interface CopilotPolicy {
  readonly clarify: { readonly llmRole: string; readonly maxTokens: number; readonly timeoutMs: number; readonly maxQuestions: number; readonly worldMaxFiles: number; readonly worldHeadBytes: number; readonly minChecks: number; readonly lookupEndings?: readonly string[]; readonly lookupWorkVerbs?: readonly string[]; readonly lookupAdnominalExceptions?: readonly string[];
    readonly workWords?: readonly string[]; readonly drawnNouns?: readonly string[]; readonly drawnWorkNouns?: readonly string[]; readonly toldVerbs?: readonly string[]; readonly toldWorkWords?: readonly string[];
    readonly openEndings?: readonly string[]; readonly openStarts?: readonly string[];
    readonly webWords?: readonly string[]; readonly webWorkWords?: readonly string[]; readonly webMadeNouns?: readonly string[];
    readonly drawingWords?: readonly string[]; readonly boothWords?: readonly string[]; readonly boothWorkWords?: readonly string[];
    readonly oneReply?: OneReplyWords; readonly oneThing?: OneThingWords; readonly newDrawing?: NewDrawingWords };
  readonly plan: { readonly maxParts: number; readonly maxReplans: number; readonly kinds: readonly string[] };
  readonly bodies: Readonly<Record<CopilotBodyId, CopilotBodyPolicy>>;
  readonly modes: Readonly<Record<string, readonly CopilotBodyId[]>>;
  readonly assign: { readonly supplyFloorPct: number; readonly unknownSupplyFactor: number; readonly loadPenalty: number; readonly outcomesLedger: string; readonly minSamples: number; readonly measuredWeight: number };
  readonly drive: { readonly partTimeoutMs: number; readonly maxMessagesPerPart: number; readonly messageMaxChars: number; readonly triesPerBody: number; readonly previewMaxBytes: number; readonly pictureMaxBytes: number; readonly snapshotMaxFiles: number; readonly ignore: readonly string[] };
  readonly verify: { readonly commandTimeoutMs: number; readonly judgeMaxBytes: number };
  readonly loop: { readonly maxRounds: number };
  readonly human: { readonly waitMs: number; readonly answerMaxChars: number; readonly category: string };
  readonly parity: { readonly maxPassRateDrop: number; readonly maxTurnsRatio: number; readonly maxExtraHumanAsks: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (o: Record<string, unknown>, k: string, where: string): number => {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`copilot-goal policy: ${where}.${k} must be a number`);
  return v;
};
const str = (o: Record<string, unknown>, k: string, where: string): string => {
  const v = o[k];
  if (typeof v !== 'string' || !v) throw new Error(`copilot-goal policy: ${where}.${k} must be a string`);
  return v;
};
const sec = (o: Record<string, unknown>, k: string): Record<string, unknown> => {
  const v = o[k];
  if (!isObj(v)) throw new Error(`copilot-goal policy: ${k} section missing`);
  return v;
};
const strs = (v: unknown, where: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`copilot-goal policy: ${where} must be a string list`);
  return v as string[];
};

/** FIRST-LINE-LOOKUP-NO-GOAL-CARD — used when the policy omits the key (a missing key must not turn every «…만들어서 보여줘»
 *  into a lookup). graphs/policies/copilot-goal.yaml carries the same lists. */
export const DEFAULT_LOOKUP_WORK_VERBS: readonly string[] = ['만들', '만든', '작성', '생성', '정리', '준비', '그려', '그린', '써', '쓴', '써서', '써 ', '분석', '요약', '번역', '편집', '수정', '고쳐', '고친', '구현', '짜', '짠', '짜서'];
export const DEFAULT_LOOKUP_TIME_NOUNS: readonly string[] = ['후', '후에', '뒤', '뒤에', '다음', '다음에', '이후', '이후에', '직후', '뒤로'];

/** FIRST-LINE-ONE-REPLY-NO-CARD — the words by which a line shows that one chat answer is all it asks for (entry-draft.ts isOneReplyLine). */
/** A line that asks for a new drawing (a screen, an app's first page) is drawn in Design, not made into a goal. */
export interface NewDrawingWords { readonly kinds: readonly string[]; readonly verbs: readonly string[]; readonly work: readonly string[] }
export interface OneThingWords { readonly nouns: readonly string[]; readonly verbs: readonly string[]; readonly blockers: readonly string[]; readonly quantities: readonly string[] }

export interface OneReplyWords { readonly greetings: readonly string[]; readonly lengths: readonly string[]; readonly say: readonly string[]; readonly translate: readonly string[]; readonly work: readonly string[]; readonly maxChars: number }

export function parseCopilotPolicy(text: string): CopilotPolicy {
  const doc = parseYaml(text) as unknown;
  if (!isObj(doc) || doc.version !== 1) throw new Error('copilot-goal policy: version 1 required');
  const c = sec(doc, 'clarify'); const p = sec(doc, 'plan'); const b = sec(doc, 'bodies'); const m = sec(doc, 'modes');
  const a = sec(doc, 'assign'); const d = sec(doc, 'drive'); const v = sec(doc, 'verify'); const l = sec(doc, 'loop'); const h = sec(doc, 'human'); const par = sec(doc, 'parity');
  const bodies = {} as Record<CopilotBodyId, CopilotBodyPolicy>;
  for (const id of COPILOT_BODIES) {
    const row = b[id];
    if (!isObj(row)) throw new Error(`copilot-goal policy: bodies.${id} missing`);
    const via = row.via;
    if (via !== 'native' && via !== 'structured' && via !== 'pty') throw new Error(`copilot-goal policy: bodies.${id}.via`);
    if (!isObj(row.fit)) throw new Error(`copilot-goal policy: bodies.${id}.fit`);
    const fit: Record<string, number> = {};
    for (const [k, x] of Object.entries(row.fit)) { if (typeof x !== 'number') throw new Error(`copilot-goal policy: bodies.${id}.fit.${k}`); fit[k] = x; }
    bodies[id] = { via, supply: typeof row.supply === 'string' ? row.supply : null, bin: typeof row.bin === 'string' && row.bin ? row.bin : null, fit };
  }
  const modes: Record<string, CopilotBodyId[]> = {};
  for (const [k, x] of Object.entries(m)) {
    const list = strs(x, `modes.${k}`);
    if (list.some((y) => !(COPILOT_BODIES as readonly string[]).includes(y))) throw new Error(`copilot-goal policy: modes.${k} names an unknown body`);
    modes[k] = list as CopilotBodyId[];
  }
  return {
    clarify: { llmRole: str(c, 'llm_role', 'clarify'), maxTokens: num(c, 'max_tokens', 'clarify'), timeoutMs: num(c, 'timeout_ms', 'clarify'), maxQuestions: num(c, 'max_questions', 'clarify'),
      worldMaxFiles: num(c, 'world_max_files', 'clarify'), worldHeadBytes: num(c, 'world_head_bytes', 'clarify'), minChecks: num(c, 'min_checks', 'clarify'), lookupEndings: c.lookup_endings === undefined ? [] : strs(c.lookup_endings, 'clarify.lookup_endings').filter(Boolean),
      lookupWorkVerbs: c.lookup_work_verbs === undefined ? DEFAULT_LOOKUP_WORK_VERBS : strs(c.lookup_work_verbs, 'clarify.lookup_work_verbs').filter(Boolean),
      lookupAdnominalExceptions: c.lookup_adnominal_exceptions === undefined ? DEFAULT_LOOKUP_TIME_NOUNS : strs(c.lookup_adnominal_exceptions, 'clarify.lookup_adnominal_exceptions').filter(Boolean),
      workWords: c.work_words === undefined ? [] : strs(c.work_words, 'clarify.work_words').filter(Boolean),
      drawnNouns: c.drawn_nouns === undefined ? [] : strs(c.drawn_nouns, 'clarify.drawn_nouns').filter(Boolean),
      drawnWorkNouns: c.drawn_work_nouns === undefined ? [] : strs(c.drawn_work_nouns, 'clarify.drawn_work_nouns').filter(Boolean),
      toldVerbs: c.told_verbs === undefined ? [] : strs(c.told_verbs, 'clarify.told_verbs').filter(Boolean),
      toldWorkWords: c.told_work_words === undefined ? [] : strs(c.told_work_words, 'clarify.told_work_words').filter(Boolean),
      openEndings: c.open_endings === undefined ? [] : strs(c.open_endings, 'clarify.open_endings').filter(Boolean),
      openStarts: c.open_starts === undefined ? [] : strs(c.open_starts, 'clarify.open_starts').filter(Boolean),
      webWords: c.web_words === undefined ? [] : strs(c.web_words, 'clarify.web_words').filter(Boolean),
      drawingWords: c.drawing_words === undefined ? [] : strs(c.drawing_words, 'clarify.drawing_words').filter(Boolean),
      boothWords: c.booth_words === undefined ? [] : strs(c.booth_words, 'clarify.booth_words').filter(Boolean),
      boothWorkWords: c.booth_work_words === undefined ? [] : strs(c.booth_work_words, 'clarify.booth_work_words').filter(Boolean),
      webWorkWords: c.web_work_words === undefined ? [] : strs(c.web_work_words, 'clarify.web_work_words').filter(Boolean),
      webMadeNouns: c.web_made_nouns === undefined ? [] : strs(c.web_made_nouns, 'clarify.web_made_nouns').filter(Boolean),
      ...(isObj(c.new_drawing) ? { newDrawing: { kinds: strs(c.new_drawing.kinds, 'clarify.new_drawing.kinds'), verbs: strs(c.new_drawing.verbs, 'clarify.new_drawing.verbs'), work: strs(c.new_drawing.work, 'clarify.new_drawing.work') } } : {}),
      ...(isObj(c.one_thing) ? { oneThing: { nouns: strs(c.one_thing.nouns, 'clarify.one_thing.nouns'), verbs: strs(c.one_thing.verbs, 'clarify.one_thing.verbs'), blockers: strs(c.one_thing.blockers, 'clarify.one_thing.blockers'), quantities: strs(c.one_thing.quantities, 'clarify.one_thing.quantities') } } : {}),
      ...(isObj(c.one_reply) ? { oneReply: { greetings: strs(c.one_reply.greetings, 'clarify.one_reply.greetings'), lengths: strs(c.one_reply.lengths, 'clarify.one_reply.lengths'), say: strs(c.one_reply.say, 'clarify.one_reply.say'),
        translate: strs(c.one_reply.translate, 'clarify.one_reply.translate'), work: strs(c.one_reply.work, 'clarify.one_reply.work'), maxChars: num(c.one_reply, 'max_chars', 'clarify.one_reply') } } : {}) },
    plan: { maxParts: num(p, 'max_parts', 'plan'), maxReplans: num(p, 'max_replans', 'plan'), kinds: strs(p.kinds, 'plan.kinds') },
    bodies,
    modes,
    assign: { supplyFloorPct: num(a, 'supply_floor_pct', 'assign'), unknownSupplyFactor: num(a, 'unknown_supply_factor', 'assign'), loadPenalty: num(a, 'load_penalty', 'assign'),
      outcomesLedger: str(a, 'outcomes_ledger', 'assign'), minSamples: num(a, 'min_samples', 'assign'), measuredWeight: num(a, 'measured_weight', 'assign') },
    drive: { partTimeoutMs: num(d, 'part_timeout_ms', 'drive'), maxMessagesPerPart: num(d, 'max_messages_per_part', 'drive'), messageMaxChars: num(d, 'message_max_chars', 'drive'), triesPerBody: num(d, 'tries_per_body', 'drive'),
      previewMaxBytes: num(d, 'preview_max_bytes', 'drive'), pictureMaxBytes: num(d, 'picture_max_bytes', 'drive'), snapshotMaxFiles: num(d, 'snapshot_max_files', 'drive'), ignore: strs(d.ignore, 'drive.ignore') },
    verify: { commandTimeoutMs: num(v, 'command_timeout_ms', 'verify'), judgeMaxBytes: num(v, 'judge_max_bytes', 'verify') },
    loop: { maxRounds: num(l, 'max_rounds', 'loop') },
    human: { waitMs: num(h, 'wait_ms', 'human'), answerMaxChars: num(h, 'answer_max_chars', 'human'), category: str(h, 'category', 'human') },
    parity: { maxPassRateDrop: num(par, 'max_pass_rate_drop', 'parity'), maxTurnsRatio: num(par, 'max_turns_ratio', 'parity'), maxExtraHumanAsks: num(par, 'max_extra_human_asks', 'parity') },
  };
}

export function loadCopilotPolicy(path = process.env.ELANOUS_COPILOT_POLICY ?? COPILOT_GOAL_POLICY_PATH): CopilotPolicy {
  if (!existsSync(path)) throw new Error(`copilot-goal policy missing: ${path}`);
  return parseCopilotPolicy(readFileSync(path, 'utf8'));
}

export const expandHome = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

// ---------- world receptors · clarify ----------

/** What the conductor reads from the folder before the brain writes done-when (the world supplies the info — no hints). */
export interface WorldFacts {
  readonly workdir: string;
  readonly git: boolean;
  readonly files: readonly { readonly path: string; readonly bytes: number }[];
  /** First bytes of the few small text files (README · data heads). */
  readonly heads: Readonly<Record<string, string>>;
}

export interface Clarified {
  readonly doneWhen: readonly CopilotCheck[];
  readonly deliverable: string;
  readonly constraints: readonly string[];
  readonly questions: readonly string[];
  readonly choices?: readonly (readonly string[])[];
}

const JSON_BLOCK = /\{[\s\S]*\}/;
function firstJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const raw = fence ?? JSON_BLOCK.exec(text)?.[0];
  if (!raw) return null;
  try { return JSON.parse(raw) as unknown; } catch { return null; }
}

export function clarifyPrompt(goal: string, world: WorldFacts, policy: CopilotPolicy, answers: Readonly<Record<string, string>> | null): { system: string; user: string } {
  const system = [
    'You turn a goal into a contract a machine can check. Answer with ONE JSON object only:',
    '{"deliverable": "<what the person gets>", "constraints": ["..."], "doneWhen": [CHECK...], "questions": ["..."]}',
    'CHECK is one of {"id":"c1","kind":"file","path":"<relative path>","contains":"<text that must appear>"} ·',
    '{"id":"c2","kind":"command","argv":["<program>","<arg>"],"expectExit":0} · {"id":"c3","kind":"judge","question":"<yes/no about the artifact>","paths":["<relative path>"]}.',
    'Paths are relative to the folder. Read the folder facts first: anything the folder already answers is NOT a question.',
    `Ask a question only when the goal cannot be done without the person (at most ${policy.clarify.maxQuestions}, all at once). No question = [].`,
    'For each question, include a matching array in "choices": [["first option", "second option"], ...]. Offer concrete plausible alternatives when known; use [] for an open question. Never invent facts as choices.',
    'If an answer is "Use your best judgment", the person delegates a discretionary decision, not an unknown fact. Never invent facts; if you cannot proceed without one, return the unresolved question in questions.',
  ].join('\n');
  const files = world.files.slice(0, policy.clarify.worldMaxFiles).map((f) => `${f.path} (${f.bytes} B)`).join('\n') || '(empty folder)';
  const heads = Object.entries(world.heads).map(([p, h]) => `--- ${p}\n${h}`).join('\n');
  const user = [`Goal: ${goal}`, `Folder: ${world.workdir} (${world.git ? 'git repo' : 'plain folder, not git'})`, `Files:\n${files}`, heads ? `Heads:\n${heads}` : '',
    answers && Object.keys(answers).length ? `The person answered:\n${Object.entries(answers).map(([q, a]) => `Q: ${q}\nA: ${a}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
  return { system, user };
}

export function parseCheck(x: unknown, i: number): CopilotCheck | null {
  if (!isObj(x)) return null;
  const id = typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `c${i + 1}`;
  const part = typeof x.part === 'string' && x.part ? { part: x.part } : {};
  if (x.kind === 'file' && typeof x.path === 'string' && x.path.trim()) {
    return { id, kind: 'file', path: x.path.trim(), ...(typeof x.contains === 'string' && x.contains ? { contains: x.contains } : {}),
      ...(typeof x.minBytes === 'number' ? { minBytes: x.minBytes } : {}), ...part };
  }
  if (x.kind === 'command' && Array.isArray(x.argv) && x.argv.length > 0 && x.argv.every((a) => typeof a === 'string')) {
    return { id, kind: 'command', argv: x.argv as string[], ...(typeof x.expectExit === 'number' ? { expectExit: x.expectExit } : {}), ...part };
  }
  if (x.kind === 'judge' && typeof x.question === 'string' && Array.isArray(x.paths) && x.paths.length > 0 && x.paths.every((a) => typeof a === 'string')) {
    return { id, kind: 'judge', question: x.question, paths: x.paths as string[], ...part };
  }
  return null;
}

/** The program of a command check can be started on this computer. A bare name is looked up on PATH (PATHEXT on Windows); Windows
 *  answers `python` with a Store placeholder in WindowsApps that runs nothing. A path is the run's own business (it may be made). */
export function programHere(program: string, which: (name: string) => string | null = (name) => Bun.which(name)): boolean {
  if (/[\\/]/.test(program)) return true;
  const at = which(program);
  return !!at && !(/^python/i.test(program) && /[\\/]WindowsApps[\\/]/i.test(at));
}

export function parseClarified(text: string, policy: CopilotPolicy, here: (program: string) => boolean = programHere): Clarified | { readonly error: string } {
  const j = firstJson(text);
  if (!isObj(j)) return { error: 'clarify answer is not a JSON object' };
  const parsed = (Array.isArray(j.doneWhen) ? j.doneWhen : []).map(parseCheck).filter((c): c is CopilotCheck => c !== null);
  // a check that cannot run here can never pass: the finished work would be reported as not finished (a homepage checked with python3
  // on a PC without Python). It is left out while another check remains; alone it stays, so the person sees what is missing.
  const runs = parsed.filter((c) => c.kind !== 'command' || here(c.argv[0]!));
  const checks = runs.length >= Math.max(1, policy.clarify.minChecks) ? runs : parsed;
  const ids = new Set<string>();
  const doneWhen = checks.map((c) => { let id = c.id; while (ids.has(id)) id = `${id}x`; ids.add(id); return { ...c, id }; });
  const questions = (Array.isArray(j.questions) ? j.questions : []).filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, policy.clarify.maxQuestions);
  if (doneWhen.length < policy.clarify.minChecks && questions.length === 0) return { error: `done-when has ${doneWhen.length} checks (< ${policy.clarify.minChecks})` };
  if (doneWhen.some((c) => (c.kind === 'file' && unsafePath(c.path)) || (c.kind === 'judge' && c.paths.some(unsafePath)))) return { error: 'a done-when path leaves the folder' };
  return {
    doneWhen,
    deliverable: typeof j.deliverable === 'string' ? j.deliverable : '',
    constraints: (Array.isArray(j.constraints) ? j.constraints : []).filter((c): c is string => typeof c === 'string'),
    questions,
    ...(Array.isArray(j.choices) && questions.length === (Array.isArray(j.questions) ? j.questions.length : 0) ? { choices: questions.map((_, i) => {
      const row = (j.choices as unknown[])[i];
      return Array.isArray(row) && row.length >= 2 && row.length <= 8 && row.every((x) => typeof x === 'string' && x.trim() && !/[\r\n]/.test(x)) ? [...new Set(row.map((x: string) => x.trim()))] : [];
    }) } : {}),
  };
}

/** A relative path that stays inside the folder. */
export { unsafePath };

// ---------- plan ----------

export function planPrompt(goal: string, c: Clarified, world: WorldFacts, policy: CopilotPolicy, rejected: readonly string[], answers: Readonly<Record<string, string>> = {}): { system: string; user: string } {
  const system = [
    `Split the goal into 1–${policy.plan.maxParts} parts. Each part is done by one worker in the same folder. Answer with ONE JSON object only:`,
    '{"parts":[{"id":"p1","title":"...","kind":"<one of ' + policy.plan.kinds.join('|') + '>","brief":"<what to make, where, how it is checked>","dependsOn":[],"checks":["c1"]}]}',
    'For map-reduce, competition, or validator work, also return fleet: {pattern: "map-reduce"|"competition"|"validator", finalizer: "<part id>"}. All other parts are independent workers with separate output files. The finalizer owns the final artifact checks. Validator uses exactly one producer and a separate validation part. Competition selects by the goal criteria, never by arrival order.',
    'Every done-when check id belongs to exactly one part. A part that needs another part\'s output names it in dependsOn. Prefer few parts.',
  ].join('\n');
  const user = [`Goal: ${goal}`, `Deliverable: ${c.deliverable}`, `Constraints: ${c.constraints.join(' · ') || '(none)'}`,
    Object.keys(answers).length ? `Person's exact answers (JSON): ${JSON.stringify(answers)}` : '',
    `Done-when checks:\n${c.doneWhen.map((x) => `${x.id}: ${JSON.stringify(x)}`).join('\n')}`,
    `Folder: ${world.git ? 'git repo' : 'plain folder'} · ${world.files.length} files`,
    rejected.length ? `Your last plan was rejected: ${rejected.join(' · ')}` : ''].filter(Boolean).join('\n\n');
  return { system, user };
}

export function parsePlan(text: string): readonly CopilotPart[] | { readonly error: string } {
  const j = firstJson(text);
  if (!isObj(j) || !Array.isArray(j.parts)) return { error: 'plan answer has no parts list' };
  const parts: CopilotPart[] = [];
  for (const [i, x] of j.parts.entries()) {
    if (!isObj(x)) continue;
    const id = typeof x.id === 'string' && x.id.trim() ? x.id.trim() : `p${i + 1}`;
    parts.push({
      id, title: typeof x.title === 'string' ? x.title : id, kind: typeof x.kind === 'string' ? x.kind : 'doc',
      brief: typeof x.brief === 'string' ? x.brief : '',
      dependsOn: (Array.isArray(x.dependsOn) ? x.dependsOn : []).filter((d): d is string => typeof d === 'string'),
      checks: (Array.isArray(x.checks) ? x.checks : []).filter((d): d is string => typeof d === 'string'),
    });
  }
  return compileFleetPattern(parts, j.fleet);
}

/** Why a plan cannot run ([] = it can) ⊕ the dependency waves. */
export function planProblems(parts: readonly CopilotPart[], checks: readonly CopilotCheck[], policy: CopilotPolicy): { problems: string[]; waves: string[][] } {
  const problems: string[] = [];
  if (parts.length === 0) problems.push('no parts');
  if (parts.length > policy.plan.maxParts) problems.push(`${parts.length} parts > max ${policy.plan.maxParts}`);
  const ids = new Set(parts.map((p) => p.id));
  if (ids.size !== parts.length) problems.push('duplicate part ids');
  for (const p of parts) {
    if (!p.brief.trim()) problems.push(`${p.id} has no brief`);
    if (!policy.plan.kinds.includes(p.kind)) problems.push(`${p.id} kind ${p.kind} is not one of ${policy.plan.kinds.join('|')}`);
    for (const d of p.dependsOn) if (!ids.has(d)) problems.push(`${p.id} depends on unknown ${d}`);
  }
  const owner = new Map<string, string>();
  for (const p of parts) for (const c of p.checks) {
    if (!checks.some((x) => x.id === c)) problems.push(`${p.id} names unknown check ${c}`);
    else if (owner.has(c)) problems.push(`check ${c} has two parts (${owner.get(c)} · ${p.id})`);
    else owner.set(c, p.id);
  }
  for (const c of checks) if (!owner.has(c.id) && !c.part) problems.push(`check ${c.id} has no part`);
  // waves (Kahn) — a cycle leaves parts unplaced
  const waves: string[][] = [];
  const placed = new Set<string>();
  while (placed.size < parts.length) {
    const wave = parts.filter((p) => !placed.has(p.id) && p.dependsOn.every((d) => placed.has(d) || !ids.has(d))).map((p) => p.id);
    if (wave.length === 0) { problems.push(`dependency cycle among ${parts.filter((p) => !placed.has(p.id)).map((p) => p.id).join(', ')}`); break; }
    for (const id of wave) placed.add(id);
    waves.push(wave);
  }
  return { problems, waves };
}

/** The part a check belongs to (plan ownership first, then the check's own `part`). */
export function checkOwner(check: CopilotCheck, parts: readonly CopilotPart[]): string | null {
  return parts.find((p) => p.checks.includes(check.id))?.id ?? (check.part && parts.some((p) => p.id === check.part) ? check.part : null);
}

// ---------- assign ----------

export interface OutcomeRow { readonly body: CopilotBodyId; readonly kind: string; readonly ok: boolean }

/** Prior fit blended with the measured pass rate once a body × kind has enough rows. */
export function fitOf(body: CopilotBodyId, kind: string, policy: CopilotPolicy, outcomes: readonly OutcomeRow[]): number {
  const prior = policy.bodies[body].fit[kind] ?? 0.5;
  const rows = outcomes.filter((r) => r.body === body && r.kind === kind);
  if (rows.length < policy.assign.minSamples) return prior;
  const rate = rows.filter((r) => r.ok).length / rows.length;
  return prior * (1 - policy.assign.measuredWeight) + rate * policy.assign.measuredWeight;
}

export interface Assignment { readonly part: string; readonly body: CopilotBodyId; readonly via: CopilotVia; readonly reason: string; readonly supplyPct: number | null }

/** One body per part: allowed by the mode · supply over the floor · not exhausted for this part · best fit × supply × load. */
export function assignParts(
  parts: readonly CopilotPart[], mode: readonly CopilotBodyId[], supply: Readonly<Partial<Record<CopilotBodyId, number | null>>>,
  policy: CopilotPolicy, outcomes: readonly OutcomeRow[], exhausted: Readonly<Record<string, readonly CopilotBodyId[]>>,
): { assigned: Assignment[]; unassigned: { part: string; reason: string }[] } {
  const load = new Map<CopilotBodyId, number>();
  const assigned: Assignment[] = [];
  const unassigned: { part: string; reason: string }[] = [];
  for (const part of parts) {
    const scored = mode.map((body) => {
      const s = supply[body];
      const known = typeof s === 'number';
      if (known && s < policy.assign.supplyFloorPct) return { body, score: -1, why: `${body} window ${s}% < floor ${policy.assign.supplyFloorPct}%`, s: s as number | null };
      if ((exhausted[part.id] ?? []).includes(body)) return { body, score: -1, why: `${body} already failed ${part.id} ${policy.drive.triesPerBody}×`, s: known ? s : null };
      const fit = fitOf(body, part.kind, policy, outcomes);
      const sup = known ? (s as number) / 100 : policy.assign.unknownSupplyFactor;
      const score = fit * sup * (1 - policy.assign.loadPenalty * (load.get(body) ?? 0));
      return { body, score, why: `fit ${fit.toFixed(2)} (${part.kind}) × supply ${known ? `${s}%` : 'unknown'} × load ${load.get(body) ?? 0}`, s: known ? s as number : null };
    });
    const best = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || mode.indexOf(a.body) - mode.indexOf(b.body))[0];
    if (!best) { unassigned.push({ part: part.id, reason: scored.map((x) => x.why).join(' · ') || 'no body in this mode' }); continue; }
    load.set(best.body, (load.get(best.body) ?? 0) + 1);
    assigned.push({ part: part.id, body: best.body, via: policy.bodies[best.body].via, reason: best.why, supplyPct: best.s });
  }
  return { assigned, unassigned };
}

// ---------- receipt (folder diff) ----------

export type FolderSnapshot = Readonly<Record<string, { readonly bytes: number; readonly sha256: string }>>;

export function diffSnapshots(before: FolderSnapshot, after: FolderSnapshot): { added: string[]; changed: string[]; removed: string[] } {
  const added: string[] = []; const changed: string[] = []; const removed: string[] = [];
  for (const [p, a] of Object.entries(after)) {
    const b = before[p];
    if (!b) added.push(p);
    else if (b.sha256 !== a.sha256) changed.push(p);
  }
  for (const p of Object.keys(before)) if (!after[p]) removed.push(p);
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() };
}

export const ignoredPath = (path: string, ignore: readonly string[]): boolean =>
  ignore.some((g) => (g.endsWith('/') ? path === g.slice(0, -1) || path.startsWith(g) || path.includes(`/${g}`) : path === g || path.endsWith(`/${g}`)));

const MIME: Readonly<Record<string, string>> = {
  md: 'text/markdown', txt: 'text/plain', json: 'application/json', csv: 'text/csv', html: 'text/html', htm: 'text/html', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', pdf: 'application/pdf', ts: 'text/x-typescript', js: 'text/javascript',
  py: 'text/x-python', yaml: 'text/yaml', yml: 'text/yaml', css: 'text/css', sh: 'text/x-shellscript',
};
export const mimeOf = (path: string): string => MIME[(path.split('.').pop() ?? '').toLowerCase()] ?? 'application/octet-stream';

// ---------- parity ----------

export interface ModeScore { readonly goals: number; readonly passed: number; readonly turns: number; readonly humanAsks: number }

export function parityVerdict(elanous: ModeScore, mixed: ModeScore, policy: CopilotPolicy): { ok: boolean; reasons: string[]; passRate: { elanous: number; mixed: number }; turnsRatio: number } {
  const rate = (m: ModeScore): number => (m.goals ? m.passed / m.goals : 0);
  const pe = rate(elanous); const pm = rate(mixed);
  const turnsRatio = elanous.turns > 0 ? mixed.turns / elanous.turns : mixed.turns > 0 ? Infinity : 1;
  const reasons: string[] = [];
  if (pe - pm > policy.parity.maxPassRateDrop + 1e-9) reasons.push(`mixed pass rate ${pm.toFixed(2)} < elanous ${pe.toFixed(2)} − ${policy.parity.maxPassRateDrop}`);
  if (turnsRatio > policy.parity.maxTurnsRatio + 1e-9) reasons.push(`mixed turns ${mixed.turns} > ${policy.parity.maxTurnsRatio}× elanous ${elanous.turns}`);
  if (mixed.humanAsks - elanous.humanAsks > policy.parity.maxExtraHumanAsks) reasons.push(`mixed asked the person ${mixed.humanAsks}× vs elanous ${elanous.humanAsks}×`);
  return { ok: reasons.length === 0, reasons, passRate: { elanous: pe, mixed: pm }, turnsRatio };
}
