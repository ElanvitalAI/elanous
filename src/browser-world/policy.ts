// ELANOUS-BROWSER-WORLD-BRIDGE ⊕ STEP-RECEIPTS — the one reader of graphs/policies/browser-world-bridge.yaml, and the pure
// rules over it: which verbs exist, how a verb's arguments are filled from the page context, which consent it needs.
// No I/O here (the desktop bundles this file).

import policyPack from '../../graphs/policies/browser-world-bridge.yaml';

export type ConsentMode = 'none' | 'once' | 'each' | 'card';
export type StepKind = 'read' | 'act' | 'doc' | 'verify' | 'implement' | 'dispatch' | 'decide';
export const STEP_KINDS: readonly StepKind[] = ['read', 'act', 'doc', 'verify', 'implement', 'dispatch', 'decide'];
export const BROWSER_MODEL_STEPS = ['read-snapshot', 'judge-page', 'draft-form'] as const;
export type BrowserModelStep = typeof BROWSER_MODEL_STEPS[number];
export interface BrowserModelRole {
  readonly routes: readonly string[];
  readonly maxUsd: number;
  readonly maxOutputTokens: number;
  readonly instruction: string;
}

export type PromoteKind = 'verify' | 'human' | 'subgraph' | 'autopsy';
export const PROMOTE_KINDS: readonly PromoteKind[] = ['verify', 'human', 'subgraph', 'autopsy'];

interface VerbBase {
  readonly id: string;
  readonly label: string;
  readonly help: string;
  readonly consent: ConsentMode;
  readonly step: StepKind;
  readonly needsInput: boolean;
}
export type WorldVerb =
  | (VerbBase & { readonly via: 'mcp'; readonly tool: string; readonly args: Readonly<Record<string, string>> })
  | (VerbBase & { readonly via: 'cli'; readonly argv: readonly string[]; readonly detach: boolean })
  | (VerbBase & { readonly via: 'local'; readonly handler: 'shell' })
  | (VerbBase & { readonly via: 'member-publish' | 'kr-docs' | 'kr-site-handoff' });

export interface KrDocsPolicy {
  readonly certificatePhrases: readonly string[];
  readonly graph: string;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly runTimeoutMs: number;
  readonly maxDocumentChars: number;
  readonly maxRows: number;
  readonly maxReportChars: number;
}

export interface PlaybookPolicy {
  readonly dir: string;
  readonly graph: string;
  readonly minSuccesses: number;
}

export interface WorldPolicy {
  readonly playbooks?: PlaybookPolicy;
  readonly krDocs?: KrDocsPolicy;
  readonly daemon: { readonly callTimeoutMs: number; readonly listTimeoutMs: number };
  readonly context: { readonly selectionMaxChars: number; readonly pageMaxChars: number; readonly inputMaxChars: number; readonly docsFolder: string };
  readonly consent: { readonly grantsFile: string; readonly cardTtlMs: number; readonly watchPollMs: number; readonly watchRetryMaxMs: number };
  readonly receipts: {
    readonly dir: string; readonly ledger: string; readonly cards: string; readonly shotsDir: string; readonly graphsDir: string;
    readonly inputChars: number; readonly resultChars: number; readonly runIdleMs: number;
  };
  readonly browserModelRoles: Readonly<Record<BrowserModelStep, BrowserModelRole>>;
  readonly browserModelFramingTokens: number;
  readonly brainRoles: Readonly<Record<StepKind, string | null>>;
  readonly promote: { readonly kinds: Readonly<Record<PromoteKind, Readonly<Record<string, unknown>>>>; readonly maxVisits: number };
  readonly cli: { readonly bin: string; readonly timeoutMs: number };
  readonly shell: { readonly timeoutMs: number; readonly outputChars: number };
  readonly desktop: { readonly timelineLimit: number; readonly timelinePreview: number; readonly thumbnailMaxPx: number; readonly screenshotMaxBytes: number; readonly drawerHeightRatio: number; readonly drawerMinPx: number; readonly pageMinPx: number; readonly chatPrefix: string };
  readonly verbs: readonly WorldVerb[];
}

const fail = (m: string): never => { throw new Error(`browser-world-bridge policy: ${m}`); };
function sec(raw: unknown, key: string): Record<string, unknown> {
  const v = (raw as Record<string, unknown> | null)?.[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(`missing section «${key}»`);
  return v as Record<string, unknown>;
}
/** consent: card TTL and the waiting-card watch (≥ 1 ms poll · retry max ≥ poll — never a busy loop). */
function consentPolicy(consent: Record<string, unknown>): WorldPolicy['consent'] {
  const watchPollMs = num(consent, 'watch_poll_ms', 'consent');
  const watchRetryMaxMs = num(consent, 'watch_retry_max_ms', 'consent');
  if (watchRetryMaxMs < watchPollMs) fail('consent.watch_retry_max_ms must be ≥ consent.watch_poll_ms');
  // A timer delay above 2^31-1 ms is turned into 1 ms by the runtime — a busy loop, not a long wait.
  if (watchRetryMaxMs > 2 ** 31 - 1) fail('consent.watch_retry_max_ms must be ≤ 2147483647 (a timer delay)');
  return { grantsFile: str(consent, 'grants_file', 'consent'), cardTtlMs: num(consent, 'card_ttl_ms', 'consent'), watchPollMs, watchRetryMaxMs };
}

function num(s: Record<string, unknown>, key: string, where: string, min = 1): number {
  const v = s[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) fail(`${where}.${key} must be a number ≥ ${min}`);
  return v as number;
}
function str(s: Record<string, unknown>, key: string, where: string): string {
  const v = s[key];
  if (typeof v !== 'string' || v.trim() === '') fail(`${where}.${key} must be a non-empty string`);
  return v as string;
}

const CONSENT: readonly ConsentMode[] = ['none', 'once', 'each', 'card'];
const VERB_ID = /^[a-z][a-z0-9-]{0,31}$/;

function parseVerb(raw: unknown, i: number): WorldVerb {
  if (!raw || typeof raw !== 'object') fail(`verbs[${i}] must be a map`);
  const v = raw as Record<string, unknown>;
  const where = `verbs[${i}]`;
  const id = str(v, 'id', where);
  if (!VERB_ID.test(id)) fail(`${where}.id «${id}» must be lower-case letters, digits and dashes`);
  const consent = v.consent as ConsentMode;
  if (!CONSENT.includes(consent)) fail(`${where}.consent must be one of ${CONSENT.join(' · ')}`);
  const step = v.step as StepKind;
  if (!STEP_KINDS.includes(step)) fail(`${where}.step must be one of ${STEP_KINDS.join(' · ')}`);
  const base: VerbBase = { id, label: str(v, 'label', where), help: str(v, 'help', where), consent, step, needsInput: v.needs_input === true };
  if (v.via === 'mcp') {
    const args = v.args ?? {};
    if (typeof args !== 'object' || Array.isArray(args) || !Object.values(args as object).every((x) => typeof x === 'string')) fail(`${where}.args must map names to template strings`);
    return { ...base, via: 'mcp', tool: str(v, 'tool', where), args: args as Record<string, string> };
  }
  if (v.via === 'cli') {
    if (!Array.isArray(v.argv) || v.argv.length === 0 || !v.argv.every((x) => typeof x === 'string')) fail(`${where}.argv must be a non-empty list of strings`);
    return { ...base, via: 'cli', argv: v.argv as string[], detach: v.detach === true };
  }
  if (v.via === 'local') {
    if (v.handler !== 'shell') fail(`${where}.handler must be shell`);
    return { ...base, via: 'local', handler: 'shell' };
  }
  if (v.via === 'member-publish') {
    if (consent !== 'each' || !base.needsInput) fail(`${where} must require a handle and consent for each publish`);
    return { ...base, via: 'member-publish' };
  }
  if (v.via === 'kr-site-handoff' && consent === 'none') return { ...base, via: 'kr-site-handoff' };
  if (v.via === 'kr-docs' && consent === 'each') return { ...base, via: 'kr-docs' };
  return fail(`${where}.via must be mcp · cli · local · member-publish · kr-docs (each consent) · kr-site-handoff (none consent)`);
}

export function parseWorldPolicy(raw: unknown = policyPack): WorldPolicy {
  if ((raw as Record<string, unknown> | null)?.version !== 1) fail('version must be 1');
  const daemon = sec(raw, 'daemon');
  const context = sec(raw, 'context');
  const consent = sec(raw, 'consent');
  const receipts = sec(raw, 'receipts');
  const playbooks = Object.hasOwn(raw as object, 'playbooks') ? sec(raw, 'playbooks') : undefined;
  const minSuccesses = playbooks && num(playbooks, 'min_successes', 'playbooks');
  if (playbooks && !Number.isSafeInteger(minSuccesses)) fail('playbooks.min_successes must be an integer');
  const brain = sec(raw, 'brain');
  const promote = sec(raw, 'promote');
  const cli = sec(raw, 'cli');
  const shell = sec(raw, 'shell');
  const desktop = sec(raw, 'desktop');
  const ratio = desktop.drawer_height_ratio;
  if (typeof ratio !== 'number' || !(ratio > 0 && ratio < 1)) fail('desktop.drawer_height_ratio must be between 0 and 1');
  const roles = (brain.roles ?? {}) as Record<string, unknown>;
  const brainRoles = {} as Record<StepKind, string | null>;
  for (const k of STEP_KINDS) {
    const r = roles[k];
    if (r !== null && (typeof r !== 'string' || r === '')) fail(`brain.roles.${k} must be a role name or null`);
    brainRoles[k] = r as string | null;
  }
  const browserModelRoles = {} as Record<BrowserModelStep, BrowserModelRole>;
  for (const step of BROWSER_MODEL_STEPS) {
    const role = sec(roles, step);
    const where = `brain.roles.${step}`;
    const routes = role.routes;
    if (!Array.isArray(routes) || !routes.length || !routes.every(r => typeof r === 'string' && r.trim()) || new Set(routes).size !== routes.length) {
      fail(`${where}.routes must be a non-empty list of unique route names`);
    }
    const maxOutputTokens = num(role, 'max_output_tokens', where);
    if (!Number.isSafeInteger(maxOutputTokens)) fail(`${where}.max_output_tokens must be an integer`);
    browserModelRoles[step] = {
      routes: routes as string[],
      maxOutputTokens,
      maxUsd: num(role, 'max_usd', where, 0),
      instruction: str(role, 'instruction', where),
    };
  }
  const kindsRaw = (promote.kinds ?? {}) as Record<string, unknown>;
  const kinds = {} as Record<PromoteKind, Record<string, unknown>>;
  for (const k of PROMOTE_KINDS) {
    const n = kindsRaw[k] as Record<string, unknown> | undefined;
    if (!n || typeof n.kind !== 'string' || typeof n.recipe !== 'string') fail(`promote.kinds.${k} needs kind and recipe`);
    kinds[k] = { ...n! };
  }
  const verbsRaw = (raw as Record<string, unknown>).verbs;
  if (!Array.isArray(verbsRaw) || verbsRaw.length === 0) fail('verbs must be a non-empty list');
  const verbs = (verbsRaw as unknown[]).map(parseVerb);
  const ids = new Set<string>();
  for (const v of verbs) { if (ids.has(v.id)) fail(`verb «${v.id}» is declared twice`); ids.add(v.id); }
  const krDocs = verbs.some(v => v.via === 'kr-docs') ? sec(raw, 'kr_docs') : undefined;
  const phrases = krDocs?.certificate_phrases;
  if (krDocs && (!Array.isArray(phrases) || !phrases.length || phrases.some(p => typeof p !== 'string' || !p.trim()))) {
    fail('kr_docs.certificate_phrases must be a non-empty list of non-empty strings');
  }
  return {
    ...(krDocs && { krDocs: {
      certificatePhrases: phrases as string[],
      graph: str(krDocs, 'graph', 'kr_docs'),
      maxBytes: num(krDocs, 'max_bytes', 'kr_docs'),
      timeoutMs: num(krDocs, 'timeout_ms', 'kr_docs'),
      runTimeoutMs: num(krDocs, 'run_timeout_ms', 'kr_docs'),
      maxDocumentChars: num(krDocs, 'max_document_chars', 'kr_docs'),
      maxRows: num(krDocs, 'max_rows', 'kr_docs'),
      maxReportChars: num(krDocs, 'max_report_chars', 'kr_docs'),
    } }),
    daemon: { callTimeoutMs: num(daemon, 'call_timeout_ms', 'daemon'), listTimeoutMs: num(daemon, 'list_timeout_ms', 'daemon') },
    context: {
      selectionMaxChars: num(context, 'selection_max_chars', 'context'),
      pageMaxChars: num(context, 'page_max_chars', 'context'),
      inputMaxChars: num(context, 'input_max_chars', 'context'),
      docsFolder: str(context, 'docs_folder', 'context'),
    },
    consent: consentPolicy(consent),
    ...(playbooks && { playbooks: {
      dir: str(playbooks, 'dir', 'playbooks'),
      graph: str(playbooks, 'graph', 'playbooks'),
      minSuccesses: minSuccesses!,
    } }),
    receipts: {
      dir: str(receipts, 'dir', 'receipts'), ledger: str(receipts, 'ledger', 'receipts'), cards: str(receipts, 'cards', 'receipts'),
      shotsDir: str(receipts, 'shots_dir', 'receipts'), graphsDir: str(receipts, 'graphs_dir', 'receipts'),
      inputChars: num(receipts, 'input_chars', 'receipts'), resultChars: num(receipts, 'result_chars', 'receipts'),
      runIdleMs: num(receipts, 'run_idle_ms', 'receipts'),
    },
    brainRoles,
    browserModelRoles,
    browserModelFramingTokens: num(brain, 'framing_tokens', 'brain'),
    promote: { kinds, maxVisits: num(promote, 'max_visits', 'promote') },
    cli: { bin: str(cli, 'bin', 'cli'), timeoutMs: num(cli, 'timeout_ms', 'cli') },
    shell: { timeoutMs: num(shell, 'timeout_ms', 'shell'), outputChars: num(shell, 'output_chars', 'shell') },
    desktop: {
      timelineLimit: num(desktop, 'timeline_limit', 'desktop'),
      timelinePreview: num(desktop, 'timeline_preview', 'desktop'),
      thumbnailMaxPx: num(desktop, 'thumbnail_max_px', 'desktop'),
      screenshotMaxBytes: num(desktop, 'screenshot_max_bytes', 'desktop'),
      drawerHeightRatio: ratio as number, drawerMinPx: num(desktop, 'drawer_min_px', 'desktop'), pageMinPx: num(desktop, 'page_min_px', 'desktop'), chatPrefix: str(desktop, 'chat_prefix', 'desktop') },
    verbs,
  };
}

/* ── page context → tool input ── */

export interface PageContext {
  url: string;
  title: string;
  selection?: string;
  attachmentUrl?: string;
  /** The page as text (accessibility snapshot or innerText) — only read when a verb's template uses {page}. */
  page?: string;
  /** What the person typed (or the selection, for verbs that take a request). */
  input?: string;
}

const cut = (s: string | undefined, n: number): string => {
  const t = (s ?? '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** Does any template of this verb read the whole page ({page} · {selection_or_page})? Then the surface fetches the page text. */
export function verbNeedsPage(verb: WorldVerb): boolean {
  if (verb.via === 'member-publish' || verb.via === 'kr-docs') return true;
  const templates = verb.via === 'mcp' ? Object.values(verb.args) : verb.via === 'cli' ? verb.argv : [];
  return templates.some((t) => /\{(page|selection_or_page)\}/.test(t));
}

/** The values a template may use (cut to the policy sizes). */
export function contextValues(ctx: PageContext, policy: Pick<WorldPolicy, 'context'>, now: Date, home: string): Record<string, string> {
  const c = policy.context;
  const selection = cut(ctx.selection, c.selectionMaxChars);
  const page = cut(ctx.page, c.pageMaxChars);
  const title = cut(ctx.title, 200);
  const host = hostOf(ctx.url) || 'page';
  const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return {
    url: ctx.url,
    title,
    host,
    selection,
    page,
    input: cut(ctx.input || ctx.selection, c.inputMaxChars),
    selection_or_title: selection || title,
    selection_or_page: selection || page || title,
    doc_path: `${home.replace(/\/+$/, '')}/${c.docsFolder}/${host}-${stamp}`,
  };
}

/** Fill `{name}` placeholders. Unknown names are left as written (a policy typo shows up in the result, never silently empty). */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-z_]+)\}/g, (all, name: string) => (name in values ? values[name]! : all));
}

/** argv for the `local` shell verb: whitespace-separated words, '…' and "…" quote a word. No shell: no pipes, globs or $vars. */
export function splitArgv(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text.trim())) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

/** The question a consent dialog / side panel asks before a verb runs (product text — English). */
export function consentQuestion(verb: WorldVerb, host: string, input: string): { message: string; detail: string; always: boolean } {
  const where = host || 'this page';
  const what = verb.needsInput && input ? `\n\n«${input.length > 200 ? `${input.slice(0, 200)}…` : input}»` : '';
  if (verb.via === 'local') {
    return { message: `Run this on your computer?`, detail: `Elanous runs the selected text from ${where} as one command (no shell).${what}`, always: false };
  }
  return { message: `${verb.label} with Elanous?`, detail: `${verb.help}. Elanous reads ${where}${verbNeedsPage(verb) ? ' (the page text)' : ''} for this.${what}`, always: verb.consent === 'once' };
}

/* ── desktop drawer geometry ── */

export interface Box { x: number; y: number; width: number; height: number }

/** The page rect split into page (top) and the world drawer (bottom). The page keeps at least page_min_px. */
export function drawerSplit(page: Box, policy: Pick<WorldPolicy, 'desktop'>): { page: Box; drawer: Box } {
  const d = policy.desktop;
  let h = Math.max(d.drawerMinPx, Math.round(page.height * d.drawerHeightRatio));
  if (page.height - h < d.pageMinPx) h = Math.max(0, page.height - d.pageMinPx);
  return {
    page: { x: page.x, y: page.y, width: page.width, height: page.height - h },
    drawer: { x: page.x, y: page.y + page.height - h, width: page.width, height: h },
  };
}
