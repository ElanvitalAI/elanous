// RECIPE-BOOK (대표 11-30 18:3x «이런 레시피 북을 만드는 게 어떨까요 · 스스로 참조가 가능하도록») — the stuck-and-unstick book.
//
// S: on 11-30 the Claude OP unstuck the federation by hand a dozen times (slot floor pinned · greens 0 on main reds · hands «all ✋»
//    · supply 0 · rail rc 78 written as 0 · installed build rolled back · tabs exited after a reboot · person input lost · mail ledger
//    «database is locked» · a coordinator question unanswered 21 min · …). Each fix lived in one chat, one PR body or one seat file.
// C: the lever table (docs/conductor/FEATURE-SHIP-ACCELERATION §1c · src/loops/throughput-controller LEVERS) covers nine throughput
//    levers only; the landing knowhow (seat-state/OP/LANDING-KNOWHOW.md · docs/conductor/landing-20/) and the K-OP cards are prose
//    that no signal points at. eln OP, the coordinators and the loop agents cannot find «this signal → this fix» on their own.
// Q: one book, YAML (graphs/recipes/*.yaml — everything YAML), keyed by machine-readable signals, that the tools print next to
//    the signal and the OP / coordinator turn context carries?
// A: one recipe = {id (the L-… lever namespace) · signals (pulse constraint · top-blocker kind · anomaly rule · incident key prefix ·
//    status-board state · ledger / log / mail text) · check (1–3 eln lines) · device (kit · loop · policy · PR — present / pending /
//    missing) · manual (only when the device does not run) · owner · lesson · source}. Pure parse ⊕ lint ⊕ find ⊕ match here;
//    the CLI is `eln recipe find|show|list|lint` (src/cli/recipe-cli.ts). The pulse throughput block, els status-board, the incident
//    card and the WORLD block print the matching ids (fail-open: an unreadable book prints nothing).
// 세 얼굴: 관측 = `eln recipe lint` ⊕ the lint ratchet (recipe-book.test.ts) · 판단 근거 = the YAML signals ⊕ the device state (a
//          present device names a repo file the ratchet checks) · 수복과 인계 = the device closes it; the manual lines are the
//          fallback; a `missing` device names the cell to open.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const RECIPE_SCHEMA = 'recipe/1';
export const RECIPE_ID_RE = /^L-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u;
/** Where a signal is read: the tool that prints it. */
export const SIGNAL_SOURCES = ['pulse', 'top-blocker', 'anomaly', 'incident', 'status-board', 'ledger', 'log', 'mail', 'cli'] as const;
export type SignalSource = typeof SIGNAL_SOURCES[number];
export const DEVICE_STATES = ['present', 'pending', 'missing'] as const;
export type DeviceState = typeof DEVICE_STATES[number];
export const CHECK_MAX = 3; // not-policy: recipe/1 schema shape (check lines per card)
export const MANUAL_MAX = 4; // not-policy: recipe/1 schema shape (manual steps per card)
export const LESSON_MAX = 200; // not-policy: recipe/1 schema shape (lesson length)
/** How many recipes a turn context / a board line carries. */
export const RECIPES_PER_CONTEXT = 3;

export interface RecipeSignal { readonly source: SignalSource; readonly match: string }
export interface RecipeDevice {
  readonly state: DeviceState;
  readonly name: string;
  /** present: the file that is the device (repo-relative is checked by the ratchet; `~/…` = an ops file outside the repo). */
  readonly evidence?: string;
  /** pending: the PR that lands the device. */
  readonly pr?: number;
  /** missing (or a known gap of a present device): the cell to open. */
  readonly cell?: string;
}
export interface Recipe {
  readonly id: string;
  readonly title: string;
  readonly signals: readonly RecipeSignal[];
  readonly words: readonly string[];
  readonly check: readonly string[];
  readonly device: RecipeDevice;
  readonly manual: readonly string[];
  readonly owner: string;
  readonly lesson: string;
  readonly source: { readonly date: string; readonly refs: readonly string[]; readonly crown?: string; readonly absorbed?: string };
  readonly related: readonly string[];
  readonly file: string;
}
export interface RecipeBook { readonly recipes: readonly Recipe[]; readonly errors: readonly string[]; readonly dir: string }

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** Parse one recipe file. Errors name the file and the field; a recipe with errors is still returned when it has an id. */
export function parseRecipe(text: string, file: string): { recipe: Recipe | null; errors: string[] } {
  const errors: string[] = [];
  const e = (m: string) => errors.push(`${file}: ${m}`);
  let raw: Record<string, unknown>;
  try { raw = (parseYaml(text) ?? {}) as Record<string, unknown>; } catch (x) { return { recipe: null, errors: [`${file}: yaml — ${x instanceof Error ? x.message.split('\n')[0] : String(x)}`] }; }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { recipe: null, errors: [`${file}: not a mapping`] };
  if (raw.schema !== RECIPE_SCHEMA) e(`schema must be ${RECIPE_SCHEMA}`);
  const id = str(raw.id);
  if (!RECIPE_ID_RE.test(id)) e(`id ${JSON.stringify(id)} must match ${RECIPE_ID_RE.source}`);
  if (basename(file) !== `${id}.yaml`) e(`file name must be ${id}.yaml`);
  const title = str(raw.title); if (!title) e('title required');
  const signals: RecipeSignal[] = [];
  for (const s of Array.isArray(raw.signals) ? raw.signals : []) {
    const o = (s ?? {}) as Record<string, unknown>;
    const source = str(o.source) as SignalSource; const match = str(o.match);
    if (!(SIGNAL_SOURCES as readonly string[]).includes(source)) e(`signal source ${JSON.stringify(source)} not in ${SIGNAL_SOURCES.join('|')}`);
    if (!match) e('signal match required');
    if (match) signals.push({ source, match });
  }
  if (!signals.length) e('at least one signal');
  const check = strs(raw.check);
  if (check.length < 1 || check.length > CHECK_MAX) e(`check: 1–${CHECK_MAX} lines`);
  for (const c of check) if (!/^(eln|els) [a-z]/u.test(c)) e(`check «${c}» must be an eln / els line`);
  const d = (raw.device ?? {}) as Record<string, unknown>;
  const state = str(d.state) as DeviceState;
  if (!(DEVICE_STATES as readonly string[]).includes(state)) e(`device.state must be ${DEVICE_STATES.join('|')}`);
  const device: RecipeDevice = { state, name: str(d.name), ...(str(d.evidence) ? { evidence: str(d.evidence) } : {}),
    ...(Number.isInteger(d.pr) ? { pr: d.pr as number } : {}), ...(str(d.cell) ? { cell: str(d.cell) } : {}) };
  if (!device.name) e('device.name required');
  if (state === 'present' && !device.evidence) e('device present → evidence (the file that is the device)');
  if (state === 'pending' && device.pr === undefined) e('device pending → pr');
  if (state === 'missing' && !device.cell) e('device missing → cell (the candidate to open)');
  const manual = strs(raw.manual);
  if (manual.length < 1 || manual.length > MANUAL_MAX) e(`manual: 1–${MANUAL_MAX} lines (the minimum when the device does not run)`);
  const owner = str(raw.owner); if (!owner) e('owner required');
  const lesson = str(raw.lesson);
  if (!lesson || lesson.length > LESSON_MAX) e(`lesson: one line ≤ ${LESSON_MAX} chars`);
  const so = (raw.source ?? {}) as Record<string, unknown>;
  const source = { date: str(so.date), refs: strs(so.refs), ...(str(so.crown) ? { crown: str(so.crown) } : {}), ...(str(so.absorbed) ? { absorbed: str(so.absorbed) } : {}) };
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(source.date)) e('source.date YYYY-MM-DD');
  if (!source.refs.length) e('source.refs: at least one (PR · mail · doc)');
  if (!id) return { recipe: null, errors };
  return { recipe: { id, title, signals, words: strs(raw.words), check, device, manual, owner, lesson, source, related: strs(raw.related), file }, errors };
}

/** The repo's book directory (graphs/recipes). */
export function defaultRecipeDir(): string { return join(import.meta.dir, '..', '..', '..', 'graphs', 'recipes'); }

/** Read every *.yaml in the book (sorted). Never throws: an unreadable dir is an error line. Duplicate ids are errors. */
export function readRecipeBook(dir: string = defaultRecipeDir()): RecipeBook {
  const recipes: Recipe[] = []; const errors: string[] = [];
  let files: string[] = [];
  try { files = readdirSync(dir).filter(f => f.endsWith('.yaml')).sort(); } catch (x) { return { recipes, errors: [`${dir}: ${x instanceof Error ? x.message : String(x)}`], dir }; }
  const seen = new Set<string>();
  for (const f of files) {
    let text: string;
    try { text = readFileSync(join(dir, f), 'utf8'); } catch (x) { errors.push(`${f}: ${x instanceof Error ? x.message : String(x)}`); continue; }
    const r = parseRecipe(text, f);
    errors.push(...r.errors);
    if (!r.recipe) continue;
    if (seen.has(r.recipe.id)) { errors.push(`${f}: duplicate id ${r.recipe.id}`); continue; }
    seen.add(r.recipe.id); recipes.push(r.recipe);
  }
  return { recipes, errors, dir };
}

let cache: { dir: string; at: number; mtime: number; book: RecipeBook } | null = null;
const CACHE_MS = 60_000; // not-policy: one minute re-read window for the hot print paths (unit cache)
/** Cached book for the print paths (pulse block · incident card · WORLD). Fail-open: an empty book. */
export function recipeBook(dir: string = defaultRecipeDir(), nowMs = Date.now()): RecipeBook {
  try {
    const mtime = existsSync(dir) ? statSync(dir).mtimeMs : 0;
    if (cache && cache.dir === dir && cache.mtime === mtime && nowMs - cache.at < CACHE_MS) return cache.book;
    const book = readRecipeBook(dir);
    cache = { dir, at: nowMs, mtime, book };
    return book;
  } catch { return { recipes: [], errors: [], dir }; }
}
export function resetRecipeCacheForTest(): void { cache = null; }

const norm = (s: string) => s.toLowerCase().replace(/\s+/gu, ' ').trim();

/** A live signal matches a recipe signal when the sources agree and the value equals the match, starts with «match:» (incident
 *  keys · `subject-lost:<agent>:<sig>`), or (ledger / log / mail / cli text) contains it. */
export function signalMatches(sig: RecipeSignal, live: { source: SignalSource; value: string }): boolean {
  if (sig.source !== live.source) return false;
  const m = norm(sig.match); const v = norm(live.value);
  if (!m || !v) return false;
  if (v === m || v.startsWith(`${m}:`)) return true;
  return (live.source === 'ledger' || live.source === 'log' || live.source === 'mail' || live.source === 'cli' || live.source === 'status-board') && v.includes(m);
}

/** Recipes for live signals, best first (its own id › more matched signals › id) — at most `n`. */
export function recipesForSignals(book: RecipeBook, live: ReadonlyArray<{ source: SignalSource; value: string }>, n = RECIPES_PER_CONTEXT): Recipe[] {
  // A live value that IS a recipe id (the pulse lever id) leads: the lever's own recipe ranks over its neighbours.
  const scored = book.recipes.map(r => ({ r, s: live.filter(l => r.signals.some(sig => signalMatches(sig, l))).length + (live.some(l => l.value === r.id) ? 2 : 0) })).filter(x => x.s > 0);
  return scored.sort((a, b) => b.s - a.s || a.r.id.localeCompare(b.r.id)).slice(0, n).map(x => x.r);
}

/** `eln recipe find <signal|word>`: an exact id or signal match ranks first, then words in id · title · words · lesson · signals. */
export function findRecipes(book: RecipeBook, query: string): Array<{ recipe: Recipe; score: number; why: string }> {
  const q = norm(query);
  if (!q) return [];
  const toks = q.split(' ').filter(t => (/^[\x20-\x7e]+$/u.test(t) ? t.length >= 3 : t.length >= 2)); // ascii «is» · «on» are noise; 한글 두 자는 낱말
  const out: Array<{ recipe: Recipe; score: number; why: string }> = [];
  for (const r of book.recipes) {
    let score = 0; const why: string[] = [];
    if (norm(r.id) === q) { score += 100; why.push('id'); }
    const exact = r.signals.filter(s => norm(s.match) === q || q.startsWith(`${norm(s.match)}:`));
    if (exact.length) { score += 50 * exact.length; why.push(`signal ${exact.map(x => `${x.source}:${x.match}`).join(',')}`); }
    else {
      const inText = r.signals.find(s => q.includes(norm(s.match)) || norm(s.match).includes(q));
      if (inText) { score += 20; why.push(`signal ${inText.source}:${inText.match}`); }
    }
    const hay = norm([r.id, r.title, ...r.words, r.lesson, r.device.name, ...r.signals.map(s => s.match)].join(' '));
    const hit = toks.filter(t => hay.includes(t));
    if (hit.length) { score += hit.length * 2; why.push(`words ${hit.join(',')}`); }
    if (score > 0) out.push({ recipe: r, score, why: why.join(' · ') });
  }
  return out.sort((a, b) => b.score - a.score || a.recipe.id.localeCompare(b.recipe.id));
}

export const DEVICE_MARK: Record<DeviceState, string> = { present: '장치 있음', pending: '착지 전', missing: '장치 없음' };

/** One line: «L-X — title · 장치 있음 kit/y · 확인 eln …». */
export function recipeLine(r: Recipe): string {
  const dev = `${DEVICE_MARK[r.device.state]} ${r.device.name}${r.device.pr ? ` #${r.device.pr}` : ''}${r.device.state === 'missing' && r.device.cell ? ` → 칸 ${r.device.cell}` : ''}`;
  return `${r.id} — ${r.title} · ${dev} · 확인 ${r.check[0]}`;
}

/** The full card (`eln recipe show <id>`). */
export function renderRecipe(r: Recipe): string {
  const d = r.device;
  return [
    `# ${r.id} — ${r.title}`,
    `신호: ${r.signals.map(s => `${s.source}:${s.match}`).join(' · ')}`,
    '확인:', ...r.check.map(c => `  $ ${c}`),
    `장치: ${DEVICE_MARK[d.state]} — ${d.name}${d.evidence ? ` (${d.evidence})` : ''}${d.pr ? ` · PR #${d.pr}` : ''}${d.cell ? ` · 칸 ${d.cell}` : ''}`,
    '장치가 안 돌 때(최소):', ...r.manual.map(m => `  - ${m}`),
    `주인: ${r.owner}`,
    `교훈: ${r.lesson}`,
    `출처: ${r.source.date} · ${r.source.refs.join(' ')}${r.source.crown ? ` · CEO ${r.source.crown}` : ''}${r.source.absorbed ? ` · 흡수 ${r.source.absorbed}` : ''}`,
    ...(r.related.length ? [`관련: ${r.related.join(' ')}`] : []),
  ].join('\n');
}

/** The one print-path line: «📖 레시피 L-A · L-B — eln recipe show L-A» ('' when none). Fail-open. */
export function recipeHintLine(live: ReadonlyArray<{ source: SignalSource; value: string }>, book?: RecipeBook): string {
  try {
    const hits = recipesForSignals(book ?? recipeBook(), live);
    return hits.length ? `📖 레시피 ${hits.map(r => r.id).join(' · ')} — eln recipe show ${hits[0]!.id}` : '';
  } catch { return ''; }
}

/** The turn-context lines (WORLD): up to RECIPES_PER_CONTEXT recipe lines for the live signals. Fail-open: []. */
export function recipeContextLines(live: ReadonlyArray<{ source: SignalSource; value: string }>, book?: RecipeBook): string[] {
  try {
    const hits = recipesForSignals(book ?? recipeBook(), live);
    if (!hits.length) return [];
    return [`- 📖 Recipes for the signals now (graphs/recipes · eln recipe show <id>):`, ...hits.map(r => `  ${recipeLine(r)}`)];
  } catch { return []; }
}

// ── RECIPE-REACH (12-01 «레시피가 모두에게 닿게») ─────────────────────────────────────────────────────────────────────
// S: #41007 printed the recipe ids on four tools (pulse · status-board · incident · WORLD) — OP and whoever ran the tool saw them.
// C: a coordinator turn, a loop agent's voice / L0 card, a hand's `work next` / pull mail, a ✋ / block answer and the Claude Code
//    · agy hands (no eln TUI context at all) never carried a recipe.
// Q: one line, one source, every actor's next input?
// A: {@link recipeReachLine} = the recipes for the live signals (the saved fed snapshot) ⊕ the door's own text (signal matches
//    only — word hits are too loose for an unasked line) · fallback (doors that end a hand's turn) = {@link RECIPE_DOOR_LINE}.
//    The doors call kit/recipe-book/live.ts (reads the snapshot dir) — no second book, no copy of the find.
export type LiveSignal = { source: SignalSource; value: string };

/** The line a hand without a recipe hit still carries: where to look when stuck (the agy · Claude Code hands' only path). */
export const RECIPE_DOOR_LINE = '📖 막히면 `eln recipe find <증상>` — 신호 → 확인 → 장치 → 손 처치 (graphs/recipes)';

/** The live signals of a saved fed snapshot (`latest.json`: top blocker ⊕ anomaly rules) · fail-open []. */
export function snapshotSignals(dir: string): LiveSignal[] {
  try {
    const snap = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')) as { top?: { kind?: string; route?: string } | null; anomalies?: Array<{ rule?: string }> };
    const live: LiveSignal[] = [];
    if (snap.top?.kind && snap.top.route !== 'none') live.push({ source: 'top-blocker', value: snap.top.kind });
    for (const a of snap.anomalies ?? []) if (typeof a.rule === 'string') live.push({ source: 'anomaly', value: a.rule });
    return live;
  } catch { return []; }
}

/** The recipe ids for the live signals ⊕ a door's text (signal-level matches only) — best first, ≤ RECIPES_PER_CONTEXT. */
export function reachIds(book: RecipeBook, live: readonly LiveSignal[], text = ''): string[] {
  const ids = recipesForSignals(book, live).map(r => r.id);
  if (text.trim()) for (const h of findRecipes(book, text)) if (h.why.includes('signal') && !ids.includes(h.recipe.id)) ids.push(h.recipe.id);
  return ids.slice(0, RECIPES_PER_CONTEXT);
}

/** One line for any actor's next input: «📖 레시피 A · B — eln recipe show A» · none → the door line (`door`) or ''. Fail-open. */
export function recipeReachLine(live: readonly LiveSignal[], o: { text?: string; door?: boolean; book?: RecipeBook } = {}): string {
  try {
    const ids = reachIds(o.book ?? recipeBook(), live, o.text ?? '');
    if (ids.length) return `📖 레시피 ${ids.join(' · ')} — eln recipe show ${ids[0]}`;
  } catch { /* fail-open */ }
  return o.door ? RECIPE_DOOR_LINE : '';
}
