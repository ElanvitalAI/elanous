// COPILOT-GOAL-CONDUCTOR — the in-process handlers of graphs/work/copilot-goal.yaml and runCopilotGoal (the one call the CLI, the
// desktop copilot view and the scenes make). Pure over ports: scenes pass fakes, src/copilot/live.ts the live ones.
// Every body — Elanous or an external CLI — is driven through ONE face (ports.runPart → worker-contract events) and every part
// returns the SAME receipt, built here from the folder diff and checks the conductor itself runs. That is the parity mechanism:
// nothing downstream (verify · autopsy · the view) can tell which body made an artifact except by the receipt's `body` field.
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import type { WorkerEvent } from '../worker/contract.js';
import { pageGuide } from '../design/page-guide.js';
import { readMadePage } from '../kit/made-check/index.js';
import type { OpenListAnswer } from '../works/open-list-check.js';
import {
  COPILOT_GOAL_GRAPH_PATH, assignParts, checkOwner, clarifyPrompt, parseCheck, diffSnapshots, ignoredPath, mimeOf, parseClarified, parsePlan, planPrompt, planProblems, unsafePath,
  type Assignment, type Clarified, type CopilotPolicy, type FolderSnapshot, type OutcomeRow, type WorldFacts,
} from './goal.js';
import {
  COPILOT_BODIES, CopilotEventLog, copilotEventsPath,
  type CopilotArtifact, type CopilotBodyId, type CopilotCheck, type CopilotCheckResult, type CopilotPart, type CopilotReceipt, type CopilotVia,
} from './events.js';

export interface PartRunRequest {
  readonly part: CopilotPart;
  readonly body: CopilotBodyId;
  readonly via: CopilotVia;
  readonly workdir: string;
  readonly brief: string;
  /** Extra environment for the body's process (the hetero-body handoff in/out folders) — merged over the universe's own. */
  readonly env?: Readonly<Record<string, string>>;
  readonly attempt: number;
  /** The body's session from its last try on this part (resume = steer with the reasons, not a cold start). */
  readonly session: string | null;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface PartRunResult {
  readonly ended: 'ok' | 'error' | 'timeout' | 'asks';
  /** The path actually taken (a structured adapter that is missing falls back to pty — reported, never hidden). */
  readonly via: CopilotVia;
  readonly text: string;
  readonly turns: number;
  readonly asks: readonly string[];
  readonly session: string | null;
}

export interface HumanCard {
  readonly title: string; readonly questions: readonly string[]; readonly why: string;
  /** The AI asks the person about the work itself («영업시간은요?»). Absent: the run is stuck on its own matters (no body left, checks red). */
  readonly aboutTheWork?: boolean;
}

export interface CopilotPorts {
  readonly policy: CopilotPolicy;
  /** The Elanous brain layer (role-llm · policy clarify.llm_role) — clarify · plan · judge. Never a raw CLI. */
  readonly llm: (system: string, user: string) => Promise<string>;
  readonly world: (workdir: string) => WorldFacts;
  /** % left in each body's subscription window (eln usage) · null = unknown. */
  readonly supply: () => Promise<Partial<Record<CopilotBodyId, number | null>>>;
  readonly outcomes: () => readonly OutcomeRow[];
  readonly recordOutcomes?: (rows: readonly OutcomeRow[]) => void;
  readonly snapshot: (workdir: string) => FolderSnapshot;
  readonly readText: (workdir: string, path: string, maxBytes: number) => string | null;
  /** Pages the part wrote with the page kit's blocks get their sheet, colors and pictures into the file (src/design/page-kit). */
  readonly finishPages?: (workdir: string, paths: readonly string[]) => boolean;
  readonly runCommand: (workdir: string, argv: readonly string[], timeoutMs: number) => Promise<{ exit: number; out: string }>;
  /** Drive one part on one body; `onEvent` gets the body's worker-contract events as they happen. */
  readonly runPart: (req: PartRunRequest, onEvent: (e: WorkerEvent) => void) => Promise<PartRunResult>;
  /** A copy of an artifact the view can open (null = none). */
  readonly preview: (workdir: string, path: string, runId: string) => string | null;
  /** One decision card; `onRaised` fires the moment the card exists (the view shows needs-you while the person reads) · resolves
   *  with the answers, or answered:false when the person stayed silent past human.wait_ms. */
  readonly askHuman: (card: HumanCard, onRaised: (card: string | null) => void) => Promise<{ answered: boolean; card: string | null; answers: Readonly<Record<string, string>> }>;
  /** The bodies installed on this machine (policy bodies.<id>.bin on PATH). Absent = every body counts as present. */
  readonly present?: () => Promise<readonly CopilotBodyId[]>;
  /** Check whether a made app exposes customer names or phone numbers without a password. */
  readonly openList?: (workdir: string) => Promise<OpenListAnswer>;
}

/** panes = the bodies the user has open (the desktop / els copilot view passes its pane set). When given it wins over `present`;
 *  a mode only ever assigns bodies that are both in the mode and open/installed — no Elanous pane → Elanous is never assigned. */
export interface CopilotGoalInput {
  readonly goal: string; readonly workdir: string; readonly mode: string; readonly panes?: readonly CopilotBodyId[];
  /** A preset's own done-when (the Practice tracks · src/copilot/practice.ts): clarify takes it as is, the brain only plans. */
  readonly preset?: { readonly doneWhen: readonly CopilotCheck[]; readonly deliverable: string };
  /** The project it runs for (the chat's project): kept in the run's own ledger. */
  readonly project?: string;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Run state the handlers share (one graph run = one closure). Exposed for the scenes' assertions. */
export interface CopilotState {
  input: CopilotGoalInput | null;
  world: WorldFacts | null;
  clarified: Clarified | null;
  answers: Record<string, string>;
  parts: CopilotPart[];
  waves: string[][];
  replans: number;
  planRejected: string[];
  round: number;
  bonusRounds: number;
  assignments: Map<string, Assignment>;
  receipts: Map<string, CopilotReceipt>;
  sessions: Map<string, string | null>;
  tries: Map<string, number>;
  exhausted: Record<string, CopilotBodyId[]>;
  toRun: Set<string>;
  lastResults: CopilotCheckResult[];
  failing: string[];
  turns: number;
  humanAsks: number;
  asks: string[];
  /** `asks` are the workers' own questions, not «no body can take it». */
  asksWork: boolean;
  route: string;
  cls: string;
  cardOpen: string | null;
  /** bodies open (input.panes) or installed (ports.present) — null = not narrowed */
  available: CopilotBodyId[] | null;
  unverifiedOpenList?: boolean;
}

export function newCopilotState(): CopilotState {
  return { input: null, world: null, clarified: null, answers: {}, parts: [], waves: [], replans: 0, planRejected: [], round: 0, bonusRounds: 0,
    assignments: new Map(), receipts: new Map(), sessions: new Map(), tries: new Map(), exhausted: {}, toRun: new Set(), lastResults: [], failing: [],
    turns: 0, humanAsks: 0, asks: [], asksWork: false, route: '', cls: '', cardOpen: null, available: null, unverifiedOpenList: false };
}

function inputOf(ctx: InProcessHandlerContext): CopilotGoalInput {
  const raw = (ctx.graphInput ?? ctx.input) as Record<string, unknown> | null;
  const g = isObj(raw) && isObj(raw.copilot) ? raw.copilot : null;
  if (!g || typeof g.goal !== 'string' || !g.goal.trim() || typeof g.workdir !== 'string') throw new Error('copilot-goal: input.copilot {goal, workdir, mode} is required');
  const mode = typeof g.mode === 'string' ? g.mode : 'auto';
  const panes = Array.isArray(g.panes) ? (g.panes.filter((x) => (COPILOT_BODIES as readonly unknown[]).includes(x)) as CopilotBodyId[]) : null;
  const base = { goal: g.goal.trim(), workdir: g.workdir, mode, ...(panes ? { panes } : {}), ...(typeof g.project === 'string' && g.project ? { project: g.project } : {}) };
  const p = isObj(g.preset) ? g.preset : null;
  if (!p) return base;
  const checks = (Array.isArray(p.doneWhen) ? p.doneWhen : []).map((c, i) => parseCheck(c, i));
  if (checks.length === 0 || checks.some((c) => c === null)) throw new Error('copilot-goal: input.copilot.preset.doneWhen must hold valid checks');
  return { ...base, preset: { doneWhen: checks as CopilotCheck[], deliverable: typeof p.deliverable === 'string' ? p.deliverable : '' } };
}

const JUDGE_BUILT_OR_LOCK_IGNORE: readonly string[] = [
  'dist/', 'build/', 'out/', '.next/', '.nuxt/', '.svelte-kit/', '.vite/', '.turbo/', '.cache/', 'coverage/', 'target/', '.output/',
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  'Cargo.lock', 'Gemfile.lock', 'poetry.lock', 'composer.lock', 'Pipfile.lock', 'uv.lock', 'go.sum', 'flake.lock',
];
const JUDGE_BINARY_EXT = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|tiff?|heic|heif|mp[34]|wav|ogg|webm|mov|avi|mkv|flac|aac|m4a|woff2?|ttf|otf|eot|pdf|docx?|xlsx?|pptx?|zip|tar|gz|tgz|bz2|xz|7z|rar|exe|dll|so|dylib|a|o|obj|bin|wasm|class|pyc|pyo|pyd|sqlite3?|db|lockb?|min\.js|min\.css|map)$/i;
/** A key or a password file is not read into a question; only its own name in the check can ask for it. */
const JUDGE_KEEPS_SECRETS = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|id_[^/]+|[^/]*\.(?:pem|key|p12|pfx))$/i;
const JUDGE_MIN_BYTES_PER_FILE = 200; // not-policy: a shorter piece of a file says nothing

const isJudgeTextFile = (path: string): boolean =>
  !ignoredPath(path, JUDGE_BUILT_OR_LOCK_IGNORE) && !JUDGE_BINARY_EXT.test(path) && !JUDGE_KEEPS_SECRETS.test(path);

const judgeFolderPrefix = (rawPath: string): string => {
  const stripped = rawPath.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  return rawPath === '.' || rawPath === './' || stripped === '' || stripped === '.' ? '' : `${stripped}/`;
};

function readJudgeFiles(paths: readonly string[], workdir: string, ports: CopilotPorts, maxPerPath: number): {
  readonly missing: string[];
  readonly sections: readonly (readonly [string, string])[];
  readonly cut: readonly string[];
  readonly leftOut: readonly string[];
  readonly perFileLimit: number | null;
} {
  const totalLimit = maxPerPath * paths.length;
  let snapCache: FolderSnapshot | null = null;
  const getSnap = (): FolderSnapshot => (snapCache ??= ports.snapshot(workdir));

  const missing: string[] = [];
  const entries: { path: string; bytes?: number; text?: string }[] = [];
  const seen = new Set<string>();
  const addEntry = (path: string, bytes?: number, text?: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    entries.push({ path, bytes, text });
  };

  for (const rawPath of paths) {
    if (unsafePath(rawPath)) { missing.push(rawPath); continue; }
    const isExplicitFolder = rawPath === '.' || rawPath === './' || rawPath.endsWith('/');
    if (!isExplicitFolder) {
      const direct = ports.readText(workdir, rawPath, maxPerPath);
      if (direct !== null) {
        addEntry(rawPath, Buffer.byteLength(direct, 'utf8'), direct);
        continue;
      }
    }
    const prefix = judgeFolderPrefix(rawPath);
    const snap = getSnap();
    const folderFiles = Object.keys(snap)
      .filter((k) => (prefix === '' ? true : k.startsWith(prefix)) && isJudgeTextFile(k))
      .sort();
    if (folderFiles.length === 0) { missing.push(rawPath); continue; }
    for (const f of folderFiles) addEntry(f, snap[f]!.bytes);
  }

  if (missing.length) return { missing, sections: [], cut: [], leftOut: [], perFileLimit: null };

  const totalBytes = entries.reduce((sum, e) => sum + (e.bytes ?? 0), 0);
  if (totalBytes <= totalLimit) {
    const sections: [string, string][] = [];
    for (const e of entries) {
      const t = e.text ?? ports.readText(workdir, e.path, totalLimit);
      if (t === null || t.includes('\0')) continue;
      sections.push([e.path, t]);
    }
    return { missing: [], sections, cut: [], leftOut: [], perFileLimit: null };
  }

  const maxIncluded = Math.max(1, Math.floor(totalLimit / JUDGE_MIN_BYTES_PER_FILE));
  const included = entries.length <= maxIncluded ? entries : entries.slice(0, maxIncluded);
  const leftOut = entries.length <= maxIncluded ? [] : entries.slice(maxIncluded).map((e) => e.path);
  const perFile = Math.max(1, Math.floor(totalLimit / included.length));
  const sections: [string, string][] = [];
  const cut: string[] = [];

  for (const e of included) {
    const t = e.text !== undefined
      ? (Buffer.byteLength(e.text, 'utf8') > perFile ? Buffer.from(e.text, 'utf8').subarray(0, perFile).toString('utf8') : e.text)
      : ports.readText(workdir, e.path, perFile);
    if (t === null || t.includes('\0')) continue;
    const actualBytes = e.bytes ?? Buffer.byteLength(t, 'utf8');
    if (actualBytes > perFile || Buffer.byteLength(t, 'utf8') < actualBytes) cut.push(e.path);
    sections.push([e.path, t]);
  }
  return { missing: [], sections, cut, leftOut, perFileLimit: perFile };
}

/** Runs one check against the folder (the judge reads the artifact text — the body's words are never an input). */
export async function runCheck(check: CopilotCheck, workdir: string, ports: CopilotPorts, goal = ''): Promise<CopilotCheckResult> {
  const p = ports.policy;
  try {
    if (check.kind === 'file') {
      const snap = ports.snapshot(workdir)[check.path];
      if (!snap) return { check: check.id, ok: false, detail: `${check.path} missing` };
      if (check.minBytes !== undefined && snap.bytes < check.minBytes) return { check: check.id, ok: false, detail: `${check.path} ${snap.bytes} B < ${check.minBytes} B` };
      if (check.contains !== undefined) {
        const text = ports.readText(workdir, check.path, Math.max(p.verify.judgeMaxBytes, snap.bytes)) ?? '';
        if (!text.toLowerCase().includes(check.contains.toLowerCase())) return { check: check.id, ok: false, detail: `${check.path} does not contain «${check.contains}»` };
      }
      if (snap.bytes === 0) return { check: check.id, ok: false, detail: `${check.path} is empty` };
      if (/홈페이지|(?:home|landing)\s*page/i.test(goal) && /\.html?$/i.test(check.path)) {
        const text = ports.readText(workdir, check.path, p.verify.judgeMaxBytes);
        if (text === null) return { check: check.id, ok: false, detail: `${check.path} could not be read` };
        const page = readMadePage(text);
        if (page.state !== 'filled') return { check: check.id, ok: false, detail: `${check.path} has no verified page content` };
      }
      return { check: check.id, ok: true, detail: `${check.path} ${snap.bytes} B` };
    }
    if (check.kind === 'command') {
      const r = await ports.runCommand(workdir, check.argv, p.verify.commandTimeoutMs);
      const want = check.expectExit ?? 0;
      return { check: check.id, ok: r.exit === want, detail: `exit ${r.exit} (want ${want}) ${r.out.split('\n').filter((l) => l.trim()).at(-1)?.slice(0, 200) ?? ''}`.trim() };
    }
    const files = readJudgeFiles(check.paths, workdir, ports, p.verify.judgeMaxBytes);
    if (files.missing.length) return { check: check.id, ok: false, detail: `missing ${files.missing.join(', ')}` };
    if (files.sections.length === 0 && files.leftOut.length === 0) return { check: check.id, ok: false, detail: `missing ${check.paths.join(', ')}` };
    const notices: string[] = [];
    if (files.cut.length) notices.push(`Cut files (only the first ${files.perFileLimit} B of each is shown): ${files.cut.join(', ')}`);
    if (files.leftOut.length) notices.push(`Left-out files (not shown): ${files.leftOut.join(', ')}`);
    const userPrompt = [
      `Question: ${check.question}`,
      notices.length ? notices.join('\n') : '',
      files.sections.map(([path, t]) => `--- ${path}\n${t}`).join('\n'),
    ].filter(Boolean).join('\n\n');
    const answer = await ports.llm(
      'You check an artifact against one question. Read ONLY the files given. Answer with one JSON object {"yes": true|false, "why": "<one line>"}.',
      userPrompt,
    );
    const m = /\{[\s\S]*\}/.exec(answer)?.[0];
    const j = m ? (() => { try { return JSON.parse(m) as { yes?: unknown; why?: unknown }; } catch { return null; } })() : null;
    if (!j || typeof j.yes !== 'boolean') return { check: check.id, ok: false, detail: 'judge gave no yes/no' };
    return { check: check.id, ok: j.yes, detail: typeof j.why === 'string' ? j.why.slice(0, 300) : '' };
  } catch (e) {
    return { check: check.id, ok: false, detail: `check error: ${errText(e)}` };
  }
}

function briefFor(part: CopilotPart, st: CopilotState, policy: CopilotPolicy): { brief: string; handoff: string | null } {
  const c = st.clarified!;
  const checks = c.doneWhen.filter((x) => checkOwner(x, st.parts) === part.id);
  const preds = part.dependsOn.map((d) => st.receipts.get(d)).filter((r): r is CopilotReceipt => !!r);
  const handoff = preds.length
    ? `Inputs from earlier parts: ${preds.map((r) => `${r.part} (${r.body}) made ${r.artifacts.map((a) => a.path).join(', ') || 'no files'}`).join(' · ')}`
    : null;
  const prior = st.receipts.get(part.id);
  const red = st.lastResults.filter((r) => !r.ok && (checks.some((x) => x.id === r.check) || !st.clarified!.doneWhen.some((x) => x.id === r.check)));
  const lines = [
    `Goal: ${st.input!.goal}`,
    `Your part (${part.id} · ${part.kind}): ${part.title}`,
    part.brief,
    `Work in this folder: ${st.input!.workdir} (${st.world?.git ? 'git repo' : 'plain folder — do not run git'}). Write files there; keep the folder tidy.`,
    c.constraints.length ? `Constraints: ${c.constraints.join(' · ')}` : '',
    checks.length ? `Done when (checked on the files, not on your reply): ${checks.map((x) => x.kind === 'file' ? `${x.path}${x.contains ? ` contains «${x.contains}»` : ' exists'}` : x.kind === 'command' ? `\`${x.argv.join(' ')}\` exits ${x.expectExit ?? 0}` : `${x.paths.join(', ')}: ${x.question}`).join(' · ')}` : '',
    handoff ?? '',
    pageGuide(st.input!.goal, { chat: st.input!.workdir, goal: true }) ?? '',
    Object.keys(st.answers).length ? `The person said: ${Object.entries(st.answers).map(([q, a]) => `${q} → ${a}`).join(' · ')}` : '',
    prior && red.length ? `Your last try did not meet: ${red.map((r) => `${r.check}: ${r.detail}`).join(' · ')}. Fix exactly that.` : '',
    'If you cannot finish without the person, end your reply with lines starting «QUESTION:» — nothing else is asked of them.',
  ].filter(Boolean);
  void policy;
  return { brief: lines.join('\n'), handoff };
}

const QUESTION = /^\s*QUESTION:\s*(.+)$/gim;
export const asksOf = (text: string): string[] => [...text.matchAll(QUESTION)].map((m) => m[1]!.trim()).filter(Boolean);

export function createCopilotHandlers(ports: CopilotPorts, log: CopilotEventLog, st: CopilotState = newCopilotState()): InProcessHandlerRegistry {
  const policy = ports.policy;
  const modeBodies = (): readonly CopilotBodyId[] => {
    const listed = policy.modes[st.input?.mode ?? 'auto'] ?? policy.modes.auto ?? [];
    return st.available ? listed.filter((b) => st.available!.includes(b)) : listed;
  };

  const intake: InProcessHandler = async (ctx) => {
    try {
      st.input = inputOf(ctx);
      st.world = ports.world(st.input.workdir);
      let present: readonly CopilotBodyId[] | null = null;
      if (!st.input.panes && ports.present) { try { present = await ports.present(); } catch { present = null; } }
      st.available = st.input.panes ? [...st.input.panes] : present ? [...present] : null;
      log.emit({ type: 'goal', goal: st.input.goal, workdir: st.input.workdir, git: st.world.git, mode: st.input.mode, bodies: [...modeBodies()], ...(st.input.project ? { project: st.input.project } : {}) });
      return { ok: true, outcome: 'ok', result: { files: st.world.files.length, git: st.world.git }, evidence: { handler: 'copilot-intake' } };
    } catch (e) {
      return { ok: false, outcome: 'fail', error: errText(e), evidence: { handler: 'copilot-intake' } };
    }
  };

  const clarify: InProcessHandler = async () => {
    const preset = st.input!.preset;
    if (preset) {
      st.clarified = { doneWhen: preset.doneWhen, deliverable: preset.deliverable, constraints: [], questions: [] };
      log.emit({ type: 'clarified', doneWhen: preset.doneWhen, deliverable: preset.deliverable, constraints: [] });
      return { ok: true, outcome: 'clarified', result: { open_questions: 0, checks: preset.doneWhen.length }, evidence: { handler: 'copilot-clarify', preset: true } };
    }
    const second = st.clarified !== null || Object.keys(st.answers).length > 0;
    const { system, user } = clarifyPrompt(st.input!.goal, st.world!, policy, second ? st.answers : null);
    let text: string;
    try { text = await ports.llm(system, user); } catch (e) { return { ok: false, outcome: 'fail', error: `brain: ${errText(e)}`, evidence: { handler: 'copilot-clarify' } }; }
    const c = parseClarified(text, policy);
    if ('error' in c) {
      log.emit({ type: 'needs-you', card: null, questions: [], why: `the goal could not be turned into a checkable done-when: ${c.error}` });
      return { ok: true, outcome: 'invalid', result: { error: c.error, open_questions: 0 }, evidence: { handler: 'copilot-clarify' } };
    }
    if (second && Object.values(st.answers).includes('Use your best judgment') && c.questions.length) {
      log.emit({ type: 'needs-you', card: null, questions: c.questions, why: 'A required fact could not be decided from the folder.' });
      return { ok: true, outcome: 'invalid', result: { open_questions: c.questions.length }, evidence: { handler: 'copilot-clarify' } };
    }
    // asked ONCE: a second clarify never asks again (the person already answered every question at once)
    st.clarified = second ? { ...c, questions: [] } : c;
    if (st.clarified.doneWhen.length < policy.clarify.minChecks) {
      log.emit({ type: 'needs-you', card: null, questions: [], why: 'even with the answers, no checkable done-when' });
      return { ok: true, outcome: 'invalid', result: { open_questions: 0 }, evidence: { handler: 'copilot-clarify' } };
    }
    if (st.clarified.questions.length === 0) log.emit({ type: 'clarified', doneWhen: st.clarified.doneWhen, deliverable: st.clarified.deliverable, constraints: st.clarified.constraints });
    return { ok: true, outcome: 'clarified', result: { open_questions: st.clarified.questions.length, checks: st.clarified.doneWhen.length }, evidence: { handler: 'copilot-clarify', second } };
  };

  const ask: InProcessHandler = async () => {
    const questions = st.clarified?.questions ?? [];
    st.humanAsks += 1;
    let r: { answered: boolean; card: string | null; answers: Readonly<Record<string, string>> };
    const why = 'the folder does not answer these';
    let raised = false;
    const onRaised = (id: string | null): void => { if (!raised) { raised = true; log.emit({ type: 'needs-you', card: id, questions, why, ...(st.clarified?.choices ? { choices: st.clarified.choices } : {}) }); } };
    try { r = await ports.askHuman({ title: `Before I start: ${st.input!.goal}`.slice(0, 200), questions, why, aboutTheWork: true }, onRaised); }
    catch (e) { log.emit({ type: 'needs-you', card: null, questions, why: `card could not be raised: ${errText(e)}` }); return { ok: false, outcome: 'fail', error: errText(e) }; }
    onRaised(r.card);
    if (!r.answered) { st.cardOpen = r.card; return { ok: true, outcome: 'silent', result: { card: r.card }, evidence: { handler: 'copilot-ask' } }; }
    st.answers = { ...st.answers, ...r.answers };
    log.emit({ type: 'answered', card: r.card, answers: r.answers });
    return { ok: true, outcome: 'answered', result: { card: r.card }, evidence: { handler: 'copilot-ask' } };
  };

  const plan: InProcessHandler = async () => {
    const { system, user } = planPrompt(st.input!.goal, st.clarified!, st.world!, policy, st.planRejected, st.answers);
    let text: string;
    try { text = await ports.llm(system, user); } catch (e) { return { ok: false, outcome: 'fail', error: `brain: ${errText(e)}`, evidence: { handler: 'copilot-plan' } }; }
    const parts = parsePlan(text);
    st.parts = 'error' in parts ? [] : [...parts];
    if ('error' in parts) st.planRejected = [parts.error];
    return { ok: true, outcome: 'planned', result: { parts: st.parts.length }, evidence: { handler: 'copilot-plan' } };
  };

  const planCheck: InProcessHandler = () => {
    const { problems, waves } = planProblems(st.parts, st.clarified!.doneWhen, policy);
    const all = st.parts.length === 0 && st.planRejected.length ? [...st.planRejected, ...problems] : problems;
    if (all.length === 0) {
      st.waves = waves;
      st.toRun = new Set(st.parts.map((p) => p.id));
      log.emit({ type: 'plan', round: 1, parts: st.parts });
      return { ok: true, outcome: 'ok', result: { waves: waves.length }, evidence: { handler: 'copilot-plan-check' } };
    }
    st.planRejected = all;
    if (st.replans >= policy.plan.maxReplans) {
      log.emit({ type: 'needs-you', card: null, questions: [], why: `no runnable plan after ${st.replans} replans: ${all.slice(0, 3).join(' · ')}` });
      return { ok: true, outcome: 'exhausted', result: { problems: all }, evidence: { handler: 'copilot-plan-check' } };
    }
    st.replans += 1;
    return { ok: true, outcome: 'replan', result: { problems: all }, evidence: { handler: 'copilot-plan-check' } };
  };

  const assign: InProcessHandler = async () => {
    st.round += 1;
    let supply: Partial<Record<CopilotBodyId, number | null>> = {};
    try { supply = await ports.supply(); } catch { supply = {}; }
    const parts = st.parts.filter((p) => st.toRun.has(p.id));
    let outcomes: readonly OutcomeRow[] = [];
    try { outcomes = ports.outcomes(); } catch { outcomes = []; }
    const { assigned, unassigned } = assignParts(parts, modeBodies(), supply, policy, outcomes, st.exhausted);
    for (const a of assigned) st.assignments.set(a.part, a);
    if (unassigned.length) {
      st.asksWork = false;
      st.asks = unassigned.map((u) => `No body can take ${u.part} now (${u.reason}). Which body should, or should it wait?`);
      st.failing = unassigned.map((u) => u.part);
      return { ok: true, outcome: 'none', result: { unassigned }, evidence: { handler: 'copilot-assign' } };
    }
    return { ok: true, outcome: 'assigned', result: { round: st.round, parts: assigned.length }, evidence: { handler: 'copilot-assign', assigned: assigned.map((a) => `${a.part}→${a.body}`) } };
  };

  const runOne = async (part: CopilotPart, signal?: AbortSignal): Promise<CopilotReceipt> => {
    const a = st.assignments.get(part.id)!;
    const key = `${part.id}:${a.body}`;
    const attempt = (st.tries.get(key) ?? 0) + 1;
    st.tries.set(key, attempt);
    log.emit({ type: 'part-assigned', part: part.id, body: a.body, via: a.via, attempt, reason: a.reason, supplyPct: a.supplyPct });
    const { brief, handoff } = briefFor(part, st, policy);
    if (handoff) log.emit({ type: 'pane-message', part: part.id, body: a.body, direction: 'to', kind: 'handoff', text: handoff.slice(0, policy.drive.messageMaxChars) });
    log.emit({ type: 'pane-message', part: part.id, body: a.body, direction: 'to', kind: attempt > 1 || st.sessions.get(key) ? 'steer' : 'brief', text: brief });
    const workdir = st.input!.workdir;
    const before = ports.snapshot(workdir);
    let sent = 0;
    const onEvent = (e: WorkerEvent): void => {
      if (sent >= policy.drive.maxMessagesPerPart) return;
      const cap = (t: string): string => t.replace(/\s+/g, ' ').trim().slice(0, policy.drive.messageMaxChars);
      if (e.kind === 'tool') { sent += 1; log.emit({ type: 'pane-message', part: part.id, body: a.body, direction: 'from', kind: 'tool', text: cap(`${e.name} ${e.phase}${'summary' in e && e.summary ? ` · ${e.summary}` : ''}`) }); }
      else if (e.kind === 'output' && e.text.trim()) { sent += 1; log.emit({ type: 'pane-message', part: part.id, body: a.body, direction: 'from', kind: 'progress', text: cap(e.text) }); }
      else if (e.kind === 'state' && e.state === 'needs-approval') { sent += 1; log.emit({ type: 'pane-message', part: part.id, body: a.body, direction: 'from', kind: 'progress', text: cap(`needs approval: ${e.message ?? ''}`) }); }
    };
    let r: PartRunResult;
    try {
      r = await ports.runPart({ part, body: a.body, via: a.via, workdir, brief, attempt, session: st.sessions.get(key) ?? null, timeoutMs: policy.drive.partTimeoutMs, ...(signal ? { signal } : {}) }, onEvent);
    } catch (e) {
      r = { ended: 'error', via: a.via, text: errText(e), turns: 0, asks: [], session: null };
    }
    st.sessions.set(key, r.session);
    st.turns += r.turns;
    const asks = r.asks.length ? [...r.asks] : asksOf(r.text);
    if (r.text.trim()) log.emit({ type: 'pane-message', part: part.id, body: a.body, direction: 'from', kind: 'reply', text: r.text.trim().slice(0, policy.drive.messageMaxChars * 4) });
    let after = ports.snapshot(workdir);
    let d = diffSnapshots(before, after);
    if (ports.finishPages?.(workdir, [...d.added, ...d.changed])) { after = ports.snapshot(workdir); d = diffSnapshots(before, after); }
    const keep = (p: string): boolean => !ignoredPath(p, policy.drive.ignore);
    const diff = { added: d.added.filter(keep), changed: d.changed.filter(keep), removed: d.removed.filter(keep) };
    const artifacts: CopilotArtifact[] = [...diff.added, ...diff.changed].map((path) => {
      const s = after[path]!;
      const preview = s.bytes <= policy.drive.previewMaxBytes ? ports.preview(workdir, path, log.runId) : null;
      return { path, bytes: s.bytes, sha256: s.sha256, preview, mime: mimeOf(path) };
    });
    for (const artifact of artifacts) log.emit({ type: 'artifact-landed', part: part.id, body: a.body, artifact });
    // the part's own cheap checks right away (file · command) — the judge waits for verify
    const own = st.clarified!.doneWhen.filter((x) => checkOwner(x, st.parts) === part.id && x.kind !== 'judge');
    const checks: CopilotCheckResult[] = [];
    for (const c of own) checks.push(await runCheck(c, workdir, ports, st.input!.goal));
    const receipt: CopilotReceipt = {
      part: part.id, body: a.body, via: r.via, attempt, ended: asks.length && r.ended === 'ok' ? 'asks' : r.ended,
      artifacts, diff, checks, turns: r.turns, summary: r.text.split('\n').filter((l) => l.trim()).at(-1)?.slice(0, 300) ?? '', asks,
    };
    st.receipts.set(part.id, receipt);
    log.emit({ type: 'receipt', receipt });
    return receipt;
  };

  const drive: InProcessHandler = async (ctx) => {
    try {
      // waves in order · parts of a wave one after another (exact per-part folder diff) · only the parts this round runs
      for (const wave of st.waves) {
        for (const id of wave) {
          if (!st.toRun.has(id)) continue;
          if (ctx.signal?.aborted) return { ok: false, outcome: 'fail', error: 'stopped' };
          const part = st.parts.find((p) => p.id === id)!;
          await runOne(part, ctx.signal);
          void ctx.reportProgress?.({ phase: 'generate', note: `round ${st.round} · ${id} done` });
        }
      }
      return { ok: true, outcome: 'driven', result: { round: st.round, ran: [...st.toRun] }, evidence: { handler: 'copilot-drive' } };
    } catch (e) {
      return { ok: false, outcome: 'fail', error: errText(e), evidence: { handler: 'copilot-drive' } };
    }
  };

  const verify: InProcessHandler = async () => {
    const results: CopilotCheckResult[] = [];
    for (const c of st.clarified!.doneWhen) results.push(await runCheck(c, st.input!.workdir, ports, st.input!.goal));
    if (results.every((r) => r.ok) && ports.openList) {
      let listAnswer: OpenListAnswer;
      try { listAnswer = await ports.openList(st.input!.workdir); }
      catch (e) { listAnswer = { state: 'unknown', why: errText(e) }; }
      if (listAnswer.state === 'open') {
        st.unverifiedOpenList = false;
        results.push({
          check: 'open-list',
          ok: false,
          detail: `names and phone numbers can be read by anybody at ${listAnswer.at.join(', ')}; ask for a password the owner chooses, or use Elanous's own booking part`,
        });
      } else {
        st.unverifiedOpenList = listAnswer.state === 'unknown';
      }
    }
    st.lastResults = results;
    const pass = results.every((r) => r.ok);
    log.emit({ type: 'verify', round: st.round, pass, results });
    if (pass) return { ok: true, outcome: 'pass', result: { checks: results.length }, evidence: { handler: 'copilot-verify' } };
    const red = results.filter((r) => !r.ok);
    const lastWave = st.waves.at(-1) ?? [];
    const owners = new Set<string>();
    for (const r of red) {
      const c = st.clarified!.doneWhen.find((x) => x.id === r.check);
      const o = c ? checkOwner(c, st.parts) : null;
      if (o) owners.add(o); else for (const id of lastWave) owners.add(id);
    }
    // a part that asked is failing too (its question goes to the card)
    for (const [id, rc] of st.receipts) if (rc.ended === 'asks') owners.add(id);
    st.failing = [...owners];
    return { ok: true, outcome: 'red', result: { red: red.length, failing: st.failing.length }, evidence: { handler: 'copilot-verify', red: red.map((r) => `${r.check}: ${r.detail}`) } };
  };

  const failure: InProcessHandler = () => {
    const receipts = st.failing.map((id) => st.receipts.get(id)).filter((r): r is CopilotReceipt => !!r);
    const asks = receipts.flatMap((r) => r.asks);
    const red = st.lastResults.filter((r) => !r.ok).map((r) => `${r.check}: ${r.detail}`);
    const ended = receipts.map((r) => r.ended);
    // asks = a hand raise (only the person can answer) · else the body ran and the done-when is red / the body died
    const death = asks.length
      ? { kind: 'hand-raise', id: `${log.runId}-r${st.round}`, ref: st.failing.join(','), text: asks.join('\n') }
      : { kind: 'run-died', id: `${log.runId}-r${st.round}`, ref: st.failing.join(','),
        cls: ended.includes('timeout') ? 'copilot-body-timeout' : ended.includes('error') ? 'copilot-body-error' : 'copilot-done-when-red', text: red.join(' · ') };
    st.asks = asks;
    st.asksWork = asks.length > 0;
    return { ok: true, outcome: 'ok', result: { ask: `copilot part failure (${st.failing.join(', ')})`, death }, evidence: { handler: 'copilot-failure' } };
  };

  const triage: InProcessHandler = (ctx) => {
    const a = ctx.outputs.autopsy as Record<string, unknown> | undefined;
    const inner = a && isObj(a.result) ? a.result : a;
    st.route = typeof inner?.route === 'string' ? inner.route : typeof a?.outcome === 'string' ? a.outcome : 'needs-human';
    st.cls = typeof inner?.cls === 'string' ? inner.cls : '';
    // a body that failed a part tries_per_body times is exhausted for that part → the next assign reassigns
    for (const id of st.failing) {
      const as = st.assignments.get(id);
      if (as && (st.tries.get(`${id}:${as.body}`) ?? 0) >= policy.drive.triesPerBody) st.exhausted[id] = [...new Set([...(st.exhausted[id] ?? []), as.body])];
    }
    st.toRun = new Set(st.failing);
    const roundsLeft = Math.max(0, policy.loop.maxRounds + st.bonusRounds - st.round);
    const bodiesLeft = st.failing.length === 0 ? 0 : Math.min(...st.failing.map((id) => modeBodies().filter((b) => !(st.exhausted[id] ?? []).includes(b)).length));
    const next = st.route === 'needs-human' || roundsLeft === 0 || bodiesLeft === 0 ? 'card'
      : st.failing.some((id) => (st.exhausted[id] ?? []).includes(st.assignments.get(id)?.body as CopilotBodyId)) ? 'reassign' : 'retry';
    log.emit({ type: 'autopsy', round: st.round, parts: st.failing, route: st.route, cls: st.cls, next });
    return { ok: true, outcome: 'ok', result: { route: st.route, rounds_left: roundsLeft, bodies_left: bodiesLeft, cls: st.cls }, evidence: { handler: 'copilot-triage', next } };
  };

  const card: InProcessHandler = async () => {
    const red = st.lastResults.filter((r) => !r.ok).map((r) => `${r.check}: ${r.detail}`);
    const questions = st.asks.length ? st.asks
      : [`${st.failing.join(', ') || 'The goal'} did not meet done-when after ${st.round} rounds (${red.slice(0, 3).join(' · ') || st.cls || 'no detail'}). How should I proceed?`];
    const why = `autopsy ${st.route}${st.cls ? ` (${st.cls})` : ''} · round ${st.round}`;
    st.humanAsks += 1;
    let r: { answered: boolean; card: string | null; answers: Readonly<Record<string, string>> };
    let raised = false;
    const onRaised = (id: string | null): void => { if (!raised) { raised = true; log.emit({ type: 'needs-you', card: id, questions, why }); } };
    try { r = await ports.askHuman({ title: `Stuck: ${st.input!.goal}`.slice(0, 200), questions, why, ...(st.asksWork && st.asks.length ? { aboutTheWork: true } : {}) }, onRaised); }
    catch (e) { log.emit({ type: 'needs-you', card: null, questions, why: `${why} · card could not be raised: ${errText(e)}` }); return { ok: false, outcome: 'fail', error: errText(e) }; }
    onRaised(r.card);
    if (!r.answered) { st.cardOpen = r.card; return { ok: true, outcome: 'silent', result: { card: r.card }, evidence: { handler: 'copilot-card' } }; }
    st.answers = { ...st.answers, ...r.answers };
    log.emit({ type: 'answered', card: r.card, answers: r.answers });
    // the answer is new information: one more round, every body open again for the failing parts
    st.bonusRounds += 1;
    for (const id of st.failing) st.exhausted[id] = [];
    st.asks = [];
    st.route = '';
    if (st.toRun.size === 0) st.toRun = new Set(st.parts.map((p) => p.id));
    return { ok: true, outcome: 'answered', result: { card: r.card }, evidence: { handler: 'copilot-card' } };
  };

  return {
    'copilot-intake': intake, 'copilot-clarify': clarify, 'copilot-ask': ask, 'copilot-plan': plan, 'copilot-plan-check': planCheck,
    'copilot-assign': assign, 'copilot-drive': drive, 'copilot-verify': verify, 'copilot-failure': failure, 'copilot-triage': triage, 'copilot-card': card,
  };
}

export type CopilotTerminal = 'done' | 'needs-you' | 'failed';

export interface CopilotOutcome {
  readonly runId: string;
  readonly terminal: CopilotTerminal;
  readonly path: readonly string[];
  readonly rounds: number;
  readonly turns: number;
  readonly humanAsks: number;
  readonly artifacts: readonly string[];
  readonly receipts: readonly CopilotReceipt[];
  readonly eventsPath: string | null;
  readonly summary: string;
}

/** Walk graphs/work/copilot-goal.yaml for one goal. Emits the event stream (file ⊕ `onEvent`) and ends with one `done` event. */
export async function runCopilotGoal(input: CopilotGoalInput, ports: CopilotPorts, opts: {
  readonly stateRoot?: string; readonly runId?: string; readonly onEvent?: (e: import('./events.js').CopilotEvent) => void; readonly signal?: AbortSignal;
  readonly state?: CopilotState;
} = {}): Promise<CopilotOutcome> {
  const { runGraph } = await import('../graph-runner/runner.js');
  const { defaultProductionInProcessHandlers } = await import('../graph-runner/in-process-registry.js');
  const runId = opts.runId ?? `copilot-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
  const eventsPath = opts.stateRoot ? copilotEventsPath(opts.stateRoot, runId) : null;
  const log = new CopilotEventLog(runId, eventsPath);
  if (opts.onEvent) log.on(opts.onEvent);
  const st = opts.state ?? newCopilotState();
  const handlers = createCopilotHandlers(ports, log, st);
  let path: readonly string[] = [];
  let reason = '';
  try {
    const run = await runGraph(COPILOT_GOAL_GRAPH_PATH, {
      quiet: true, input: { copilot: input }, runId,
      // autopsy@1's classify-failure runs in the child unit with the same registry
      deps: { ...(opts.stateRoot ? { root: opts.stateRoot } : {}), inProcessHandlers: { ...defaultProductionInProcessHandlers(), ...handlers } },
      ...(opts.signal ? { signal: opts.signal } : {}),
    } as Parameters<typeof runGraph>[1]);
    path = run.path;
    reason = run.reason ?? '';
  } catch (e) {
    reason = errText(e);
  }
  const last = path.at(-1) ?? '';
  const terminal: CopilotTerminal = last === 'done' ? 'done' : last === 'needs-you' || last === 'card' || last === 'ask' ? 'needs-you' : 'failed';
  const artifacts = [...new Set([...st.receipts.values()].flatMap((r) => r.artifacts.map((a) => a.path)))].sort();
  const note = st.unverifiedOpenList
    ? ' · 이름과 연락처가 남에게 보이지 않는지는 확인하지 못했습니다 (Could not verify whether names and phone numbers are hidden from others)'
    : '';
  const why = terminal === 'done' ? `done-when met (${st.clarified?.doneWhen.length ?? 0} checks)${note}`
    : terminal === 'needs-you' ? `waiting on the person${st.cardOpen ? ` · card ${st.cardOpen}` : ''}` : `stopped: ${reason || path.join(' → ')}`;
  log.emit({ type: 'done', verdict: terminal, rounds: st.round, turns: st.turns, humanAsks: st.humanAsks, artifacts, reason: why });
  try {
    const kindOf = new Map(st.parts.map((p) => [p.id, p.kind]));
    const passed = new Set(st.lastResults.filter((r) => r.ok).map((r) => r.check));
    const rows: OutcomeRow[] = [...st.receipts.values()].map((r) => {
      const own = st.clarified?.doneWhen.filter((c) => checkOwner(c, st.parts) === r.part) ?? [];
      return { body: r.body, kind: kindOf.get(r.part) ?? 'doc', ok: own.length > 0 ? own.every((c) => passed.has(c.id)) : terminal === 'done' };
    });
    if (rows.length) ports.recordOutcomes?.(rows);
  } catch { /* observation */ }
  return {
    runId, terminal, path, rounds: st.round, turns: st.turns, humanAsks: st.humanAsks, artifacts, receipts: [...st.receipts.values()], eventsPath,
    summary: `copilot ${runId}: ${terminal} · rounds ${st.round} · turns ${st.turns} · asks ${st.humanAsks} · artifacts ${artifacts.length} — ${why}`,
  };
}
