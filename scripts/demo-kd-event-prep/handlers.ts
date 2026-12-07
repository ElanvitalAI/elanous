// KD-ELAN-DEMO-SCENARIO — the department Elans' work for graphs/demo/kd-event-prep/kd-event-prep.yaml («Event prep in one go»).
// S: 경동기획 (exhibition/event planning) asked for one class showing their own asks — 공통 (tool choice · prompts · tool chaining),
//    마이스사업본부 (RFP analysis → proposal), 디자인사업본부 (booth image partial edit · image → 3D), 행정 (Excel formulas).
// C: shown one by one these are five unrelated tricks; the point of Elanous is that they connect into one flow run by Elans.
// Q: how does one RFP become a checked proposal package, with each department's need visibly answered by its own Elan?
// A: one handler per graph node, each run as the Elan of its department lane (brain = a subscription CLI: claude · codex ·
//    plus Higgsfield for images/video); every step writes its artifact into the run folder and an event line (events.jsonl)
//    that the swarm visual replays. The captain Elan aggregates and checks across departments. No hints beyond the goal —
//    each Elan gets the RFP-derived inputs and its department's ask, nothing else.
// 세 얼굴: 관측 = events.jsonl (one line per step · elan · dept · artifact) ⊕ elans/<elan>/<call>.{prompt.md,out} /
//          판단 근거 = requirements.json (RFP page refs) ⊕ checks.json (captain consistency table) /
//          수복과 인계 = a step that cannot run (no Higgsfield login · no Chrome) emits a `need` event and the run goes on.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { lookupLlmTierSpec } from '../../src/model-tier/llm-tier-map.js';
import type { InProcessHandler, InProcessHandlerRegistry, InProcessHandlerResult } from '../../src/graph-runner/in-process-registry.js';

export const GRAPH_DIR = resolve(import.meta.dir, '../../graphs/demo/kd-event-prep');
export const FIXTURE_DIR = join(GRAPH_DIR, 'fixtures');
export const DEFAULT_RFP = join(FIXTURE_DIR, 'rfp-nurion-living-fair-2027.md');
export const EVENTS_SCHEMA = 'kd-event-prep.events/1';

// ── Elans (one per department lane ⊕ the captain) ─────────────────────────────────────────────────────────────────
// Every Elan thinks through Elanous's own brain layer (src/llm.ts streamLLM → the ACP-native provider: `claude:<model>` =
// Claude Code over ACP · `agy:<model>` = Antigravity/Gemini over ACP · subscription logins, no API keys). `brains` is the
// Elan's order (policy chain codex → claude-acp → gemini-acp); a step that cannot run is an event, never silent.
export type Lane = 'captain' | 'mice' | 'design' | 'admin' | 'promo';
export interface ElanInfo { readonly id: string; readonly name: string; readonly dept: string; readonly deptKo: string; readonly brains: readonly string[]; readonly tools: readonly string[] }
const CLAUDE = process.env.KD_CLAUDE_MODEL ?? `claude:${lookupLlmTierSpec('anthropic', 'balanced').model}`;
const GEMINI = process.env.KD_GEMINI_MODEL ?? 'agy:gemini-4-neon-high';
export const ELANS: Readonly<Record<Lane, ElanInfo>> = {
  captain: { id: 'elan-captain', name: 'Captain Elan', dept: 'COMMON', deptKo: '공통 · 총괄', brains: [CLAUDE, GEMINI], tools: ['organ channel', 'consistency judge'] },
  mice: { id: 'elan-mice', name: 'MICE Elan', dept: 'MICE', deptKo: '마이스사업본부', brains: [CLAUDE, GEMINI], tools: [] },
  design: { id: 'elan-design', name: 'Design Elan', dept: 'DESIGN', deptKo: '디자인사업본부', brains: [CLAUDE, GEMINI], tools: ['higgsfield gpt_image_2', 'higgsfield nano_banana_2', 'three.js'] },
  admin: { id: 'elan-admin', name: 'Admin Elan', dept: 'ADMIN', deptKo: '행정', brains: ['codex', GEMINI, CLAUDE], tools: ['xlsx formulas'] },
  promo: { id: 'elan-promo', name: 'Promo Elan', dept: 'COMMON', deptKo: '공통 · 홍보 영상', brains: [CLAUDE, GEMINI], tools: ['higgsfield video', 'hyperframes', 'epidemic sound'] },
};

export interface KdInput {
  rfp?: string;
  out: string;
  /** Replay: no model, no credits — brains answer from <replay>/elans/<elan>/<call>.out and media is copied from <replay>. */
  fixtures?: boolean;
  replay?: string;
  /** Skip the promo (no Higgsfield video) — the node emits a need and the run goes on. */
  noPromo?: boolean;
  /** Share target: `ssh:<host>` runs `pub add` there (copy) · absent = local package only (need event). */
  publish?: string;
  publishSlug?: string;
}

// ── the run log (events.jsonl) — what the swarm visual replays ───────────────────────────────────────────────────
export interface KdEvent {
  readonly seq: number; readonly at: string; readonly t: number; readonly kind: string;
  readonly elan?: string; readonly elanName?: string; readonly dept?: string; readonly deptKo?: string;
  readonly node?: string; readonly need?: string; readonly artifact?: string; readonly preview?: string;
  readonly from?: { elan: string; node: string }; readonly to?: { elan: string; node: string };
  readonly note: string; readonly data?: unknown;
}
export class RunLog {
  private seq = 0;
  readonly path: string;
  readonly all: KdEvent[] = [];
  /** Called after every event (the door rewrites organ-events.jsonl — the organ-event@1 view of the same log). */
  onEmit?: (all: readonly KdEvent[]) => void;
  constructor(readonly outDir: string, readonly startedMs = Date.now(), private readonly quiet = false) {
    mkdirSync(outDir, { recursive: true });
    this.path = join(outDir, 'events.jsonl');
    writeFileSync(this.path, '');
  }
  emit(e: Omit<KdEvent, 'seq' | 'at' | 't'> & { lane?: Lane }): KdEvent {
    const { lane, ...rest } = e;
    const who = lane ? { elan: ELANS[lane].id, elanName: ELANS[lane].name, dept: ELANS[lane].dept, deptKo: ELANS[lane].deptKo } : {};
    const rel = (p?: string) => (p && p.startsWith(this.outDir) ? relative(this.outDir, p) : p);
    const ev: KdEvent = { seq: ++this.seq, at: new Date().toISOString(), t: Math.round((Date.now() - this.startedMs) / 100) / 10, ...who, ...rest,
      ...(rest.artifact ? { artifact: rel(rest.artifact) } : {}), ...(rest.preview ? { preview: rel(rest.preview) } : {}) };
    writeFileSync(this.path, `${JSON.stringify(ev)}\n`, { flag: 'a' });
    this.all.push(ev);
    try { this.onEmit?.(this.all); } catch { /* a viewer file never stops the run */ }
    if (!this.quiet) console.error(`[${ev.t.toFixed(1).padStart(6)}s] ${ev.kind.padEnd(26)} ${(ev.elanName ?? '').padEnd(13)} ${ev.node ?? ''} ${ev.note}`);
    return ev;
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────
interface Run { code: number; stdout: string; stderr: string; ms: number }
export function run(cmd: string, args: readonly string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<Run> {
  const started = Date.now();
  return new Promise((done) => {
    execFile(cmd, [...args], { cwd: opts.cwd, env: opts.env ?? process.env, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => done({ code: error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0,
        stdout: String(stdout), stderr: String(stderr), ms: Date.now() - started }));
  });
}
export function lastJsonObject(text: string): Record<string, unknown> | undefined {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gu)].map((m) => m[1]!).reverse();
  const scanned: string[] = [];
  for (let end = text.lastIndexOf('}'); end >= 0 && scanned.length < 6; end = text.lastIndexOf('}', end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (text[i] === '}') depth++;
      else if (text[i] === '{' && --depth === 0) { scanned.push(text.slice(i, end + 1)); break; }
    }
  }
  for (const raw of [...fenced, ...scanned]) {
    try { const v = JSON.parse(raw.trim()); if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* next */ }
  }
  return undefined;
}
const which = (bin: string): string | null => {
  for (const d of (process.env.PATH ?? '').split(':')) if (d && existsSync(join(d, bin))) return join(d, bin);
  return null;
};
const esc = (s: string) => s.replace(/[&<>"]/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const krw = (n: number) => `${Math.round(n).toLocaleString('en-US')}`;

// ── shared run state (one door process · in-process handlers share it) ─────────────────────────────────────────────
export interface Requirements {
  client: string; clientEn: string; event: string; eventEn: string; venue: string; boothNo: string;
  exhibition: { start: string; end: string }; install: { start: string; end: string }; proposalDue: string; presentation?: string; designFix?: string; report?: string;
  budgetKrw: number; vatIncluded: boolean;
  booth: { widthM: number; depthM: number; areaM2: number; maxHeightM: number; type: string };
  zones: Array<{ name: string; minAreaM2?: number; sizeM?: string; note?: string }>;
  brandColors: Array<{ name: string; hex: string }>;
  keyMessage: string; goals: string[];
  deliverables: Array<{ no: number; name: string; note?: string }>;
  evaluation: Array<{ item: string; points: number }>;
  constraints: string[];
  sources?: Record<string, string>;
}
export interface Bag {
  input: KdInput; outDir: string; log: RunLog; rfpText: string; rfpPath: string;
  req?: Requirements; proposal?: string; boothV1?: string; boothV2?: string; editNote?: string;
  layout?: Layout; app3d?: string; shot3d?: string; sheet?: SheetResult; promo?: Record<string, unknown>;
  checks?: Check[]; packageDir?: string; shareUrl?: string | null; credits: number; needs: string[]; hints: string[];
  /** which Elan holds which node (from the organ split; captain nodes are the captain's). */
  laneOf: (node: string) => Lane;
  /** the brain each Elan actually thought with (call=model ref). */
  brainsUsed: Record<string, string[]>;
  llm?: Pick<typeof import('../../src/llm.js'), 'codexOAuthAvailable' | 'streamLLM'>;
  readCodexModelOverride?: () => string | undefined;
}

/** Reload what the steps wrote — Elans (LLM nodes) and code nodes share one truth: the files in the run folder. */
export function loadBag(bag: Bag): Bag {
  const o = bag.outDir;
  const J = <T>(p: string): T | undefined => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : undefined);
  bag.req = J<Requirements>(join(o, 'mice', 'requirements.json')) ?? bag.req;
  if (existsSync(join(o, 'mice', 'proposal-draft.md'))) bag.proposal = readFileSync(join(o, 'mice', 'proposal-draft.md'), 'utf8');
  if (existsSync(join(o, 'design', 'booth-v1.png'))) bag.boothV1 = join(o, 'design', 'booth-v1.png');
  if (existsSync(join(o, 'design', 'booth-v2.png'))) bag.boothV2 = join(o, 'design', 'booth-v2.png');
  const edit = J<{ change?: string }>(join(o, 'design', 'booth-image-edit.json'));
  if (edit?.change) bag.editNote = edit.change;
  const lay = J<{ layout: Layout }>(join(o, 'design', 'booth-3d', 'layout.json'));
  if (lay) bag.layout = lay.layout;
  if (existsSync(join(o, 'design', 'booth-3d', 'index.html'))) bag.app3d = join(o, 'design', 'booth-3d', 'index.html');
  if (existsSync(join(o, 'design', 'booth-3d', 'booth-3d.png'))) bag.shot3d = join(o, 'design', 'booth-3d', 'booth-3d.png');
  bag.sheet = J<SheetResult>(join(o, 'admin', 'sheet.json')) ?? bag.sheet;
  bag.promo = J<Record<string, unknown>>(join(o, 'promo', 'result.json')) ?? bag.promo;
  if (existsSync(join(o, 'package'))) bag.packageDir = join(o, 'package');
  return bag;
}

// ── brains — Elanous brain layer (streamLLM · ACP-native subscriptions) ───────────────────────────────────────────
const BLOCKED = /\[LLM PROVIDER BLOCKED\]/u;
async function think(bag: Bag, lane: Lane, call: string, promptIn: string | readonly string[], opts: { files?: string[] } = {}): Promise<string> {
  const prompt = typeof promptIn === 'string' ? promptIn : promptIn.join('\n');
  const elan = ELANS[lane];
  const dir = join(bag.outDir, 'elans', elan.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${call}.prompt.md`), prompt);
  if (bag.input.fixtures) {
    const recorded = bag.input.replay ? join(bag.input.replay, 'elans', elan.id, `${call}.out`) : '';
    if (recorded && existsSync(recorded)) { const text = readFileSync(recorded, 'utf8'); writeFileSync(join(dir, `${call}.out`), text); return text; }
    throw new Error(`replay: no recorded answer for ${elan.id}/${call} (${recorded || 'no --replay dir'})`);
  }
  const llm = bag.llm ?? await import('../../src/llm.js');
  const images = (opts.files ?? []).filter((f) => existsSync(f) && /\.(png|jpe?g|webp)$/iu.test(f));
  const content = images.length
    ? [{ type: 'text' as const, text: prompt }, ...images.map((f) => ({ type: 'image' as const,
      mediaType: /\.png$/iu.test(f) ? 'image/png' : /\.webp$/iu.test(f) ? 'image/webp' : 'image/jpeg', base64: readFileSync(f).toString('base64') }))]
    : prompt;
  const tried: string[] = [];
  for (const ref of elan.brains) {
    const codexOverride = ref === 'codex'
      ? (bag.readCodexModelOverride ? bag.readCodexModelOverride() : process.env.KD_CODEX_MODEL)?.trim()
      : undefined;
    if (ref === 'codex' && !codexOverride && !llm.codexOAuthAvailable()) {
      tried.push('codex: no codex sign-in on this host');
      bag.log.emit({ kind: 'signal', lane, note: `${elan.name} brain skip — codex (no codex sign-in on this host)`, data: { call, brain: 'codex', skip: 'no-login' } });
      continue;
    }
    const model = ref === 'codex' ? codexOverride || lookupLlmTierSpec('openai-codex', 'better').model : ref;
    const route = model.startsWith('claude:') ? 'acp:claude-code' : model.startsWith('agy:') ? 'acp:antigravity' : 'native';
    bag.log.emit({ kind: 'signal', lane, note: `${elan.name} thinking — ${call} (${route} · ${model}${images.length ? ` · sees ${images.length} image` : ''})`,
      data: { call, brain: { route, model }, prompt: relative(bag.outDir, join(dir, `${call}.prompt.md`)) } });
    try {
      const text = await llm.streamLLM([{ role: 'user', content }], () => {}, { model, usageSite: `kd-event-prep:${elan.id}` });
      if (BLOCKED.test(text) || !text.trim()) throw new Error(BLOCKED.test(text) ? text.slice(text.search(BLOCKED)).split('\n').slice(0, 3).join(' ') : 'empty answer');
      writeFileSync(join(dir, `${call}.out`), text);
      writeFileSync(join(dir, `${call}.brain.json`), `${JSON.stringify({ route, model }, null, 2)}\n`);
      (bag.brainsUsed[elan.id] ??= []).push(`${call}=${model}`);
      return text;
    } catch (e) {
      const why = (e as Error).message.slice(0, 240);
      tried.push(`${model}: ${why}`);
      bag.log.emit({ kind: 'signal', lane, note: `${elan.name} brain ${model} failed — ${why} → next in its brain order`, data: { call, brain: model, failed: why } });
    }
  }
  throw new Error(`${elan.id}/${call}: no brain answered (${tried.join(' · ')})`);
}
async function thinkJsonAs<T>(bag: Bag, lane: Lane, prompt: string | readonly string[], opts: { files?: string[] }, call: string): Promise<T> {
  return thinkJson<T>(bag, lane, call, prompt, opts);
}
async function thinkJson<T>(bag: Bag, lane: Lane, call: string, prompt: string | readonly string[], opts: { files?: string[] } = {}): Promise<T> {
  const text = await think(bag, lane, call, prompt, opts);
  const j = lastJsonObject(text);
  if (!j) throw new Error(`${ELANS[lane].id}/${call}: no JSON object in the answer`);
  return j as T;
}

// ── Higgsfield (images · edit) — the CLI the Design Elan uses; missing login/credits = a need, never a crash ─────────
interface HfResult { ok: boolean; file?: string; url?: string; credits: number; need?: string; jobId?: string }
async function higgsfield(bag: Bag, lane: Lane, model: string, args: readonly string[], outFile: string): Promise<HfResult> {
  if (bag.input.fixtures) {
    const recorded = bag.input.replay ? join(bag.input.replay, relative(bag.outDir, outFile)) : '';
    if (recorded && existsSync(recorded)) { mkdirSync(dirname(outFile), { recursive: true }); copyFileSync(recorded, outFile); return { ok: true, file: outFile, credits: 0 }; }
    return { ok: false, credits: 0, need: `replay: no recorded ${relative(bag.outDir, outFile)}` };
  }
  if (!which('higgsfield')) return { ok: false, credits: 0, need: 'higgsfield CLI not on this host (install: curl -fsSL https://raw.githubusercontent.com/higgsfield-ai/cli/main/install.sh | sh · then higgsfield auth login)' };
  const cost = await run('higgsfield', ['generate', 'cost', model, ...args], { timeoutMs: 60_000 });
  const credits = Number(/([\d.]+)\s*credits/u.exec(cost.stdout)?.[1] ?? 'NaN');
  if (cost.code !== 0) return { ok: false, credits: 0, need: `higgsfield cost refused: ${(cost.stderr || cost.stdout).trim().split('\n').at(-1)}` };
  bag.log.emit({ kind: 'credits', lane, note: `Higgsfield ${model} · ${Number.isFinite(credits) ? credits : '?'} credits`, data: { model, credits } });
  const r = await run('higgsfield', ['generate', 'create', model, ...args, '--wait', '--json'], { timeoutMs: 600_000 });
  const jobs = (() => { try { return JSON.parse(r.stdout) as unknown; } catch { return null; } })();
  const job = (Array.isArray(jobs) ? jobs[0] : jobs) as { result_url?: string; id?: string; status?: string } | null;
  const url = job?.result_url ?? /https:\/\/\S+?\.(?:png|jpg|jpeg|webp|mp4)/u.exec(r.stdout)?.[0];
  if (r.code !== 0 || !url) return { ok: false, credits: 0, need: `higgsfield ${model}: ${(r.stderr || r.stdout).trim().split('\n').at(-1)?.slice(0, 200) ?? 'no result'}` };
  bag.credits += Number.isFinite(credits) ? credits : 0;
  let bytes: ArrayBuffer;
  try {
    const res = await fetch(url);
    if (!res.ok) return { ok: false, credits, need: `higgsfield ${model}: image download returned HTTP ${res.status}` };
    bytes = await res.arrayBuffer();
  } catch {
    return { ok: false, credits, need: `higgsfield ${model}: image download failed` };
  }
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, Buffer.from(bytes));
  return { ok: true, file: outFile, url, credits: Number.isFinite(credits) ? credits : 0, ...(job?.id ? { jobId: job.id } : {}) };
}

// ── 1 · RFP analysis (마이스사업본부) ──────────────────────────────────────────────────────────────────────────────
export function requirementsMarkdown(r: Requirements): string {
  const row = (k: string, v: string, src?: string) => `| ${k} | ${v} | ${src ?? ''} |`;
  const s = r.sources ?? {};
  return [`# Requirements — ${r.event} · ${r.client}`, '', '| Item | RFP value | Source |', '|---|---|---|',
    row('Client', `${r.client} (${r.clientEn})`, s.client), row('Event', `${r.event} (${r.eventEn})`, s.event), row('Venue · booth', `${r.venue} · ${r.boothNo}`, s.venue),
    row('Exhibition', `${r.exhibition.start} ~ ${r.exhibition.end}`, s.exhibition), row('Install', `${r.install.start} ~ ${r.install.end}`, s.install),
    row('Proposal due', r.proposalDue, s.proposalDue), row('Budget', `${krw(r.budgetKrw)} KRW (${r.vatIncluded ? 'VAT incl.' : 'VAT excl.'})`, s.budget),
    row('Booth', `${r.booth.widthM} m × ${r.booth.depthM} m = ${r.booth.areaM2} ㎡ · max H ${r.booth.maxHeightM} m · ${r.booth.type}`, s.booth),
    row('Key message', r.keyMessage, s.keyMessage), '',
    '## Required zones', '', '| Zone | Size | Note |', '|---|---|---|', ...r.zones.map((z) => `| ${z.name} | ${z.sizeM ?? (z.minAreaM2 ? `≥ ${z.minAreaM2} ㎡` : '')} | ${z.note ?? ''} |`), '',
    '## Deliverables', '', ...r.deliverables.map((d) => `${d.no}. ${d.name}${d.note ? ` — ${d.note}` : ''}`), '',
    '## Evaluation (100)', '', '| Item | Points |', '|---|---|', ...r.evaluation.map((e) => `| ${e.item} | ${e.points} |`), '',
    '## Constraints', '', ...r.constraints.map((c) => `- ${c}`), ''].join('\n');
}
/** Grounding: every number the table claims must appear in the RFP text (the MICE Elan cites, the door checks). */
export function groundRequirements(r: Requirements, rfp: string): Array<{ field: string; value: string; found: boolean }> {
  const digits = rfp.replace(/[,\s]/gu, '');
  const has = (v: string | number) => digits.includes(String(v).replace(/[,\s]/gu, ''));
  const date = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return rfp.includes(`${y}년 ${m}월 ${d}일`) || rfp.includes(`${m}월 ${d}일`); };
  return [
    { field: 'budgetKrw', value: String(r.budgetKrw), found: has(r.budgetKrw) },
    { field: 'booth.widthM', value: String(r.booth.widthM), found: rfp.includes(`${r.booth.widthM}m`) },
    { field: 'booth.depthM', value: String(r.booth.depthM), found: rfp.includes(`${r.booth.depthM}m`) },
    { field: 'booth.areaM2', value: String(r.booth.areaM2), found: rfp.includes(`${r.booth.areaM2}㎡`) },
    { field: 'booth.maxHeightM', value: String(r.booth.maxHeightM), found: rfp.includes(`${r.booth.maxHeightM}m`) },
    { field: 'exhibition.start', value: r.exhibition.start, found: date(r.exhibition.start) },
    { field: 'exhibition.end', value: r.exhibition.end, found: date(r.exhibition.end) },
    { field: 'proposalDue', value: r.proposalDue, found: date(r.proposalDue) },
    { field: 'evaluation total', value: String(r.evaluation.reduce((a, e) => a + e.points, 0)), found: r.evaluation.reduce((a, e) => a + e.points, 0) === 100 },
  ];
}
const REQ_SHAPE = `{"client":"","clientEn":"","event":"","eventEn":"","venue":"","boothNo":"","exhibition":{"start":"YYYY-MM-DD","end":"YYYY-MM-DD"},"install":{"start":"YYYY-MM-DD","end":"YYYY-MM-DD"},"proposalDue":"YYYY-MM-DD","presentation":"YYYY-MM-DD","designFix":"YYYY-MM-DD","report":"YYYY-MM-DD","budgetKrw":0,"vatIncluded":false,"booth":{"widthM":0,"depthM":0,"areaM2":0,"maxHeightM":0,"type":""},"zones":[{"name":"","minAreaM2":0,"sizeM":"","note":""}],"brandColors":[{"name":"","hex":"#"}],"keyMessage":"","goals":[""],"deliverables":[{"no":1,"name":"","note":""}],"evaluation":[{"item":"","points":0}],"constraints":[""],"sources":{"budget":"p.1","booth":"p.3"}}`;

// ── 3 · budget & schedule workbook (행정) — real formulas ─────────────────────────────────────────────────────────
export interface LineItem { category: string; item: string; qty: number | 'area'; unit: string; unitPriceKrw: number; basis: string }
export interface Milestone { task: string; owner: string; workdays: number; before: string }
export interface SheetResult { file: string; preview: string; subtotal: number; contingency: number; total: number; vat: number; areaM2: number; exhibitionStart: string; exhibitionEnd: string; withinBudget: boolean; formulas: number }
const MS_DAY = 86_400_000; // not-policy: unit
const excelSerial = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / MS_DAY);
const isoOf = (serial: number) => new Date(Date.UTC(1899, 11, 30) + serial * MS_DAY).toISOString().slice(0, 10);
function workdayBack(iso: string, n: number): string {
  let d = Date.parse(`${iso}T00:00:00Z`); let left = n;
  while (left > 0) { d -= MS_DAY; const w = new Date(d).getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return new Date(d).toISOString().slice(0, 10);
}
export async function writeWorkbook(path: string, req: Requirements, items: readonly LineItem[], milestones: readonly Milestone[], contingencyPct: number): Promise<SheetResult> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  let formulas = 0;
  const F = (f: string, v: number | string, z?: string) => { formulas++; return { t: typeof v === 'number' ? 'n' : 's', f, v, ...(z ? { z } : {}) }; };
  const won = '#,##0';
  // Requirements — the RFP values every other sheet refers to (one place to change)
  const area = req.booth.widthM * req.booth.depthM;
  const reqRows: unknown[][] = [['Item', 'Value', 'Source'], ['Booth width (m)', req.booth.widthM, req.sources?.booth ?? 'RFP'], ['Booth depth (m)', req.booth.depthM, req.sources?.booth ?? 'RFP'],
    ['Booth area (㎡)', F('B2*B3', area), '=width × depth'], ['Max height (m)', req.booth.maxHeightM, req.sources?.booth ?? 'RFP'],
    ['Budget (KRW, VAT excl.)', { t: 'n', v: req.budgetKrw, z: won }, req.sources?.budget ?? 'RFP'],
    ['Exhibition start', { t: 'n', v: excelSerial(req.exhibition.start), z: 'yyyy-mm-dd' }, 'RFP'], ['Exhibition end', { t: 'n', v: excelSerial(req.exhibition.end), z: 'yyyy-mm-dd' }, 'RFP'],
    ['Install start', { t: 'n', v: excelSerial(req.install.start), z: 'yyyy-mm-dd' }, 'RFP'], ['Proposal due', { t: 'n', v: excelSerial(req.proposalDue), z: 'yyyy-mm-dd' }, 'RFP'],
    ['Contingency (%)', contingencyPct / 100, 'Admin Elan']];
  const wsReq = XLSX.utils.aoa_to_sheet(reqRows);
  wsReq['!cols'] = [{ wch: 26 }, { wch: 18 }, { wch: 18 }];
  // Rates — unit prices the estimate looks up (XLOOKUP)
  const rateRows: unknown[][] = [['Code', 'Item', 'Unit', 'Unit price (KRW)', 'Basis'], ...items.map((it, i) => [`R${String(i + 1).padStart(2, '0')}`, it.item, it.unit, { t: 'n', v: it.unitPriceKrw, z: won }, it.basis])];
  const wsRates = XLSX.utils.aoa_to_sheet(rateRows);
  wsRates['!cols'] = [{ wch: 6 }, { wch: 30 }, { wch: 8 }, { wch: 16 }, { wch: 40 }];
  // Estimate — qty × XLOOKUP(unit price) · area-based lines refer to Requirements!B4
  const n = items.length;
  const estRows: unknown[][] = [['No', 'Category', 'Item', 'Qty', 'Unit', 'Unit price', 'Amount']];
  let subtotal = 0;
  items.forEach((it, i) => {
    const r = i + 2;
    const qty = it.qty === 'area' ? area : it.qty;
    const amount = qty * it.unitPriceKrw; subtotal += amount;
    estRows.push([i + 1, it.category, it.item, it.qty === 'area' ? F('Requirements!B4', qty) : qty, it.unit,
      F(`_xlfn.XLOOKUP(C${r},Rates!B:B,Rates!D:D,0)`, it.unitPriceKrw, won), F(`D${r}*F${r}`, amount, won)]);
  });
  const last = n + 1;
  const contingency = Math.round(subtotal * contingencyPct / 100);
  const total = subtotal + contingency;
  const vat = Math.round(total * 0.1);
  estRows.push([], ['', '', 'Subtotal', '', '', '', F(`SUM(G2:G${last})`, subtotal, won)],
    ['', '', 'Contingency', '', '', '', F(`ROUND(G${last + 2}*Requirements!B11,0)`, contingency, won)],
    ['', '', 'Total (VAT excl.)', '', '', '', F(`G${last + 2}+G${last + 3}`, total, won)],
    ['', '', 'VAT 10%', '', '', '', F(`ROUND(G${last + 4}*0.1,0)`, vat, won)],
    ['', '', 'Budget check', '', '', '', F(`IF(G${last + 4}<=Requirements!B6,"OK — within budget","OVER budget")`, total <= req.budgetKrw ? 'OK — within budget' : 'OVER budget')]);
  const wsEst = XLSX.utils.aoa_to_sheet(estRows);
  wsEst['!cols'] = [{ wch: 4 }, { wch: 16 }, { wch: 30 }, { wch: 8 }, { wch: 6 }, { wch: 14 }, { wch: 16 }];
  // Summary — SUMIFS by category
  const cats = [...new Set(items.map((it) => it.category))];
  const sumRows: unknown[][] = [['Category', 'Amount (KRW)', 'Share'], ...cats.map((c, i) => {
    const v = items.filter((it) => it.category === c).reduce((a, it) => a + (it.qty === 'area' ? area : it.qty) * it.unitPriceKrw, 0);
    return [c, F(`SUMIFS(Estimate!G:G,Estimate!B:B,A${i + 2})`, v, won), F(`IFERROR(B${i + 2}/Estimate!G${last + 2},0)`, subtotal ? v / subtotal : 0, '0.0%')];
  })];
  const wsSum = XLSX.utils.aoa_to_sheet(sumRows);
  wsSum['!cols'] = [{ wch: 18 }, { wch: 16 }, { wch: 8 }];
  // Schedule — back-calculated from RFP anchors with WORKDAY
  const anchors: Record<string, { cell: string; iso: string }> = {
    'install': { cell: 'Requirements!B9', iso: req.install.start }, 'exhibition': { cell: 'Requirements!B7', iso: req.exhibition.start },
    'proposal': { cell: 'Requirements!B10', iso: req.proposalDue },
  };
  const schRows: unknown[][] = [['Task', 'Owner', 'Workdays', 'Due (anchor)', 'Start (back-calculated)']];
  milestones.forEach((m, i) => {
    const r = i + 2; const a = anchors[m.before] ?? anchors.install!;
    const due = a.iso; const start = workdayBack(due, m.workdays);
    schRows.push([m.task, m.owner, m.workdays, F(a.cell, excelSerial(due), 'yyyy-mm-dd'), F(`WORKDAY(D${r},-C${r})`, excelSerial(start), 'yyyy-mm-dd')]);
  });
  const wsSch = XLSX.utils.aoa_to_sheet(schRows);
  wsSch['!cols'] = [{ wch: 30 }, { wch: 12 }, { wch: 9 }, { wch: 14 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(wb, wsEst, 'Estimate');
  XLSX.utils.book_append_sheet(wb, wsSum, 'Summary');
  XLSX.utils.book_append_sheet(wb, wsSch, 'Schedule');
  XLSX.utils.book_append_sheet(wb, wsRates, 'Rates');
  XLSX.utils.book_append_sheet(wb, wsReq, 'Requirements');
  mkdirSync(dirname(path), { recursive: true });
  XLSX.writeFile(wb, path);
  // HTML preview (values + the formula behind each computed cell)
  const preview = path.replace(/\.xlsx$/u, '.html');
  const tbl = (name: string, ws: Record<string, unknown>) => {
    const range = XLSX.utils.decode_range(String(ws['!ref']));
    const rows: string[] = [];
    for (let R = range.s.r; R <= range.e.r; R++) {
      const cells: string[] = [];
      for (let C = range.s.c; C <= range.e.c; C++) {
        const c = ws[XLSX.utils.encode_cell({ r: R, c: C })] as { v?: unknown; f?: string; z?: string } | undefined;
        let v = c?.v ?? '';
        if (typeof v === 'number' && c?.z === 'yyyy-mm-dd') v = isoOf(v);
        else if (typeof v === 'number' && c?.z === won) v = krw(v);
        else if (typeof v === 'number' && c?.z === '0.0%') v = `${(v * 100).toFixed(1)}%`;
        cells.push(`<${R === 0 ? 'th' : 'td'}${c?.f ? ` class="f" title="=${esc(c.f)}"` : ''}>${esc(String(v))}${c?.f ? `<code>=${esc(c.f.replace(/^_xlfn\./u, ''))}</code>` : ''}</${R === 0 ? 'th' : 'td'}>`);
      }
      rows.push(`<tr>${cells.join('')}</tr>`);
    }
    return `<h2>${name}</h2><table>${rows.join('')}</table>`;
  };
  writeFileSync(preview, `<!DOCTYPE html><meta charset="utf-8"><title>Budget & schedule — ${esc(req.event)}</title><style>body{font:14px system-ui,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;margin:24px;color:#1d2751}table{border-collapse:collapse;margin-bottom:24px}td,th{border:1px solid #d7dbe6;padding:4px 8px;vertical-align:top}th{background:#f2f4f8}td.f{background:#eefaf9}code{display:block;font-size:11px;color:#0b7f7f}</style><h1>Budget &amp; schedule — formulas kept</h1>${tbl('Estimate', wsEst)}${tbl('Summary', wsSum)}${tbl('Schedule', wsSch)}${tbl('Requirements', wsReq)}`);
  return { file: path, preview, subtotal, contingency, total, vat, areaM2: area, exhibitionStart: req.exhibition.start, exhibitionEnd: req.exhibition.end, withinBudget: total <= req.budgetKrw, formulas };
}

// ── 3D booth (디자인사업본부 · image → 3D) ────────────────────────────────────────────────────────────────────────
export interface LayoutZone { name: string; kind: 'desk' | 'experience' | 'display' | 'meeting' | 'storage' | 'led' | 'ramp'; x: number; z: number; w: number; d: number; h: number; color?: string }
export interface Layout { widthM: number; depthM: number; maxHeightM: number; floorColor?: string; zones: LayoutZone[]; headerText?: string }
/** Deterministic checks on the 3D Elan's layout: inside the booth · under the height cap · zone minimums · no overlaps. */
export function checkLayout(l: Layout, req: Requirements): Array<{ check: string; ok: boolean; detail: string }> {
  const out: Array<{ check: string; ok: boolean; detail: string }> = [];
  out.push({ check: 'footprint = RFP', ok: l.widthM === req.booth.widthM && l.depthM === req.booth.depthM, detail: `${l.widthM}×${l.depthM} m vs RFP ${req.booth.widthM}×${req.booth.depthM} m` });
  const tallest = Math.max(...l.zones.map((z) => z.h));
  out.push({ check: 'height ≤ RFP max', ok: tallest <= req.booth.maxHeightM, detail: `tallest ${tallest} m vs max ${req.booth.maxHeightM} m` });
  const outside = l.zones.filter((z) => z.kind !== 'ramp' && (z.x < -0.001 || z.z < -0.001 || z.x + z.w > l.widthM + 0.001 || z.z + z.d > l.depthM + 0.001));
  out.push({ check: 'zones inside the booth', ok: outside.length === 0, detail: outside.length ? outside.map((z) => z.name).join(', ') : 'all inside' });
  const exp = l.zones.filter((z) => z.kind === 'experience').reduce((a, z) => a + z.w * z.d, 0);
  const expReq = req.zones.find((z) => /체험|experience/iu.test(z.name))?.minAreaM2 ?? 0;
  out.push({ check: 'experience zone ≥ RFP min', ok: exp >= expReq, detail: `${exp.toFixed(1)} ㎡ vs ≥ ${expReq} ㎡` });
  const meet = l.zones.find((z) => z.kind === 'meeting');
  out.push({ check: 'meeting room 3 × 3 m', ok: !!meet && meet.w >= 3 && meet.d >= 3, detail: meet ? `${meet.w}×${meet.d} m` : 'missing' });
  for (const kind of ['desk', 'display', 'storage', 'led'] as const) out.push({ check: `has ${kind}`, ok: l.zones.some((z) => z.kind === kind), detail: l.zones.filter((z) => z.kind === kind).map((z) => z.name).join(', ') || 'missing' });
  return out;
}
export function boothHtml(l: Layout, req: Requirements, wallImage: string | null): string {
  const data = JSON.stringify({ layout: l, image: wallImage, brand: req.brandColors[0]?.hex ?? '#0FA3A3', title: `${req.event} · ${req.boothNo} · ${l.widthM}×${l.depthM} m` });
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Booth 3D mock-up — ${esc(req.client)} ${esc(req.boothNo)}</title>
<style>html,body{margin:0;height:100%;background:#eef0f3;font-family:system-ui,'Apple SD Gothic Neo','Malgun Gothic',sans-serif}#app{position:fixed;inset:0}#panel{position:fixed;top:12px;left:12px;background:rgba(255,255,255,.95);border-radius:10px;padding:10px 14px;font-size:13px;color:#1d2751;box-shadow:0 2px 12px rgba(0,0,0,.15);max-width:300px}#panel b{display:block;margin-bottom:4px}#panel li{margin:2px 0}</style>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"}}</script></head>
<body><div id="app"></div><div id="panel"><b id="ttl"></b><ul id="zones" style="padding-left:16px;margin:4px 0"></ul><small>Drag = rotate · wheel = zoom · sizes in metres from the RFP</small></div>
<script type="module">
import * as THREE from 'three'; import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
const D = ${data}; const L = D.layout;
document.getElementById('ttl').textContent = D.title;
document.getElementById('zones').innerHTML = L.zones.map(z => '<li>' + z.name + ' — ' + z.w + '×' + z.d + ' m, h ' + z.h + ' m</li>').join('');
const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); r.setPixelRatio(Math.min(devicePixelRatio, 2)); r.setSize(innerWidth, innerHeight); r.shadowMap.enabled = true; document.getElementById('app').appendChild(r.domElement);
const s = new THREE.Scene(); s.background = new THREE.Color(0xeef0f3);
const cam = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.1, 200); cam.position.set(L.widthM * 1.15, L.maxHeightM * 1.55, -L.depthM * 1.25); // front = z 0 side
const ctl = new OrbitControls(cam, r.domElement); ctl.target.set(L.widthM / 2, 1.2, L.depthM / 2); ctl.enableDamping = true;
s.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.0)); const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(L.widthM + 4, 10, L.depthM + 6); sun.castShadow = true; s.add(sun);
const hall = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: 0xd9dce1 })); hall.rotation.x = -Math.PI / 2; hall.receiveShadow = true; s.add(hall);
const grid = new THREE.GridHelper(80, 80, 0xb8bcc4, 0xc9ccd2); grid.position.y = 0.002; s.add(grid);
const brand = new THREE.Color(D.brand);
const floor = new THREE.Mesh(new THREE.BoxGeometry(L.widthM, 0.1, L.depthM), new THREE.MeshStandardMaterial({ color: L.floorColor || 0xfaf7f2 })); floor.position.set(L.widthM / 2, 0.05, L.depthM / 2); floor.receiveShadow = true; s.add(floor);
const tex = D.image ? new THREE.TextureLoader().load(D.image, t => { t.colorSpace = THREE.SRGBColorSpace; }) : null;
const colors = { desk: 0xffffff, experience: 0xe8f6f5, display: 0xf4f4f4, meeting: 0xdfeceb, storage: 0xcfd4da, led: 0x111111, ramp: 0xb0b6bf };
for (const z of L.zones) {
  const glassy = z.kind === 'experience' || z.kind === 'meeting';
  const m = new THREE.MeshStandardMaterial({ color: z.color || colors[z.kind] || 0xffffff, transparent: glassy, opacity: z.kind === 'meeting' ? 0.35 : glassy ? 0.55 : 1, roughness: 0.6 });
  const h = z.kind === 'experience' ? 0.04 : z.h;
  const b = new THREE.Mesh(new THREE.BoxGeometry(z.w, h, z.d), m); b.position.set(z.x + z.w / 2, 0.1 + h / 2, z.z + z.d / 2); b.castShadow = true; b.receiveShadow = true; s.add(b);
  if (z.kind === 'led') {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(z.w, z.d) * 0.96, z.h * 0.8), new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : brand, side: THREE.DoubleSide }));
    const alongX = z.w >= z.d; const cx = z.x + z.w / 2, cz = z.z + z.d / 2; // the screen faces the booth centre
    if (alongX) { const toFront = cz > L.depthM / 2; face.position.set(cx, 0.1 + z.h * 0.55, cz + (toFront ? -1 : 1) * (z.d / 2 + 0.01)); face.rotation.y = toFront ? Math.PI : 0; }
    else { const toLeft = cx > L.widthM / 2; face.position.set(cx + (toLeft ? -1 : 1) * (z.w / 2 + 0.01), 0.1 + z.h * 0.55, cz); face.rotation.y = toLeft ? -Math.PI / 2 : Math.PI / 2; }
    s.add(face);
  }
  if (z.kind === 'experience') { const sofa = new THREE.Mesh(new THREE.BoxGeometry(Math.min(2.4, z.w * 0.5), 0.45, 0.9), new THREE.MeshStandardMaterial({ color: brand })); sofa.position.set(z.x + z.w / 2, 0.33, z.z + z.d - 0.8); sofa.castShadow = true; s.add(sofa); }
}
addEventListener('resize', () => { cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); r.setSize(innerWidth, innerHeight); });
r.setAnimationLoop(() => { ctl.update(); r.render(s, cam); }); window.__ready = true;
</script></body></html>`;
}
const CHROME_CANDIDATES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'];
export async function screenshot(html: string, png: string): Promise<string | null> {
  const chrome = process.env.KD_CHROME ?? CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) return 'no Chrome/Chromium on this host (set KD_CHROME)';
  const r = await run(chrome, ['--headless=new', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars', '--allow-file-access-from-files',
    `--user-data-dir=${join(dirname(png), '.chrome-profile')}`, '--window-size=1600,900', '--virtual-time-budget=15000', `--screenshot=${png}`, `file://${html}`], { timeoutMs: 90_000 });
  return existsSync(png) ? null : `chrome screenshot failed (${r.code}): ${r.stderr.trim().split('\n').at(-1) ?? ''}`;
}

// ── captain: consistency across departments ⊕ RFP verification table ───────────────────────────────────────────────
export interface Check { id: string; area: string; departments: string[]; expected: string; observed: string; ok: boolean | null }
export function consistencyChecks(b: Bag): Check[] {
  const r = b.req!; const out: Check[] = [];
  const add = (id: string, area: string, departments: string[], expected: string, observed: string, ok: boolean | null) => out.push({ id, area, departments, expected, observed, ok });
  add('area-3d', 'Booth size', ['MICE', 'DESIGN'], `${r.booth.widthM}×${r.booth.depthM} m (RFP p.3)`, b.layout ? `${b.layout.widthM}×${b.layout.depthM} m (3D)` : 'no 3D layout', b.layout ? b.layout.widthM === r.booth.widthM && b.layout.depthM === r.booth.depthM : null);
  add('area-excel', 'Booth area', ['MICE', 'ADMIN'], `${r.booth.areaM2} ㎡`, b.sheet ? `${b.sheet.areaM2} ㎡ (Requirements!B4)` : 'no workbook', b.sheet ? b.sheet.areaM2 === r.booth.areaM2 : null);
  add('height-3d', 'Max height', ['MICE', 'DESIGN'], `≤ ${r.booth.maxHeightM} m`, b.layout ? `${Math.max(...b.layout.zones.map((z) => z.h))} m tallest` : 'no 3D layout', b.layout ? Math.max(...b.layout.zones.map((z) => z.h)) <= r.booth.maxHeightM : null);
  add('budget', 'Budget', ['MICE', 'ADMIN'], `≤ ${krw(r.budgetKrw)} KRW (VAT excl.)`, b.sheet ? `${krw(b.sheet.total)} KRW` : 'no workbook', b.sheet ? b.sheet.withinBudget : null);
  add('dates-excel', 'Exhibition dates', ['MICE', 'ADMIN'], `${r.exhibition.start} ~ ${r.exhibition.end}`, b.sheet ? `${b.sheet.exhibitionStart} ~ ${b.sheet.exhibitionEnd} (Requirements)` : 'no workbook', b.sheet ? b.sheet.exhibitionStart === r.exhibition.start && b.sheet.exhibitionEnd === r.exhibition.end : null);
  const compact = (s: string) => s.replace(/[\s«»"'“”·.,!?]/gu, '');
  add('message-proposal', 'Key message', ['MICE'], r.keyMessage, b.proposal ? (compact(b.proposal).includes(compact(r.keyMessage)) ? 'in the proposal' : 'missing from the proposal') : 'no proposal', b.proposal ? compact(b.proposal).includes(compact(r.keyMessage)) : null);
  const promoCopy = typeof b.promo?.storyboard === 'string' && existsSync(String(b.promo.storyboard)) ? readFileSync(String(b.promo.storyboard), 'utf8') : '';
  add('message-promo', 'Promo copy = proposal key message', ['MICE', 'COMMON'], r.keyMessage, promoCopy ? (compact(promoCopy).includes(compact(r.keyMessage)) ? 'in the promo storyboard' : 'not in the promo storyboard') : 'no promo', promoCopy ? compact(promoCopy).includes(compact(r.keyMessage)) : null);
  const boothNoInPromo = promoCopy ? promoCopy.includes(r.boothNo) : null;
  add('booth-promo', 'Booth number in promo', ['MICE', 'COMMON'], r.boothNo, promoCopy ? (boothNoInPromo ? 'shown' : 'not shown') : 'no promo', boothNoInPromo);
  for (const c of checkLayout(b.layout ?? { widthM: 0, depthM: 0, maxHeightM: 0, zones: [] }, r).filter((x) => x.check.startsWith('has') || x.check.startsWith('experience') || x.check.startsWith('meeting'))) {
    add(`zone-${c.check.replace(/\W+/gu, '-')}`, `Zone: ${c.check}`, ['MICE', 'DESIGN'], 'RFP p.3 required zones', c.detail, b.layout ? c.ok : null);
  }
  // RFP deliverables → package artifacts
  const has = (p?: string | null) => !!p && existsSync(p);
  const map: Array<[RegExp, boolean, string]> = [[/영상|video/iu, has(b.promo?.mp4 as string | undefined), 'promo/promo-16x9.mp4'], [/제안서|proposal/iu, has(b.proposal ? join(b.outDir, 'mice', 'proposal-draft.md') : null), 'mice/proposal-draft.md'],
    [/시안|투시도|design/iu, has(b.boothV2) || has(b.boothV1), 'design/booth-v1.png · booth-v2.png'], [/3D/iu, has(b.app3d), 'design/booth-3d/index.html'],
    [/예산|budget/iu, has(b.sheet?.file), 'admin/budget-schedule.xlsx'], [/일정|schedule/iu, has(b.sheet?.file), 'admin/budget-schedule.xlsx (Schedule)']];
  for (const d of r.deliverables) {
    const hit = map.find(([re]) => re.test(d.name));
    add(`deliverable-${d.no}`, `RFP deliverable ${d.no}: ${d.name}`, ['COMMON'], 'artifact in the package', hit ? (hit[1] ? hit[2] : `missing (${hit[2]})`) : 'not in this demo scope', hit ? hit[1] : null);
  }
  return out;
}

export function packageIndex(b: Bag, checks: Check[], cover: string): string {
  const r = b.req!; const rel = (p?: string | null) => (p ? relative(join(b.outDir, 'package'), p) : '');
  const pass = checks.filter((c) => c.ok === true).length; const fail = checks.filter((c) => c.ok === false).length; const na = checks.filter((c) => c.ok === null).length;
  const card = (title: string, dept: string, body: string) => `<section class="card"><div class="dept">${esc(dept)}</div><h2>${esc(title)}</h2>${body}</section>`;
  const img = (p?: string | null, missing = 'not produced') => (p && existsSync(p) ? `<img src="${esc(rel(p))}" alt="">` : `<p class="na">${missing}</p>`);
  const promoMp4 = typeof b.promo?.mp4 === 'string' ? b.promo.mp4 : null;
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Proposal package — ${esc(r.client)} · ${esc(r.event)}</title>
<style>body{margin:0;font:15px/1.55 system-ui,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;background:#fbfbfd;color:#1d2751}header{padding:28px 32px;background:#0FA3A3;color:#fff}header h1{margin:0 0 6px;font-size:26px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:18px;padding:24px 32px}.card{background:#fff;border:1px solid #e3e6ee;border-radius:10px;padding:16px 18px}.card img,.card video{width:100%;border-radius:8px}.dept{font-size:12px;color:#0b7f7f;font-weight:600}.card h2{margin:4px 0 10px;font-size:17px}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #eef0f4;padding:5px 6px;text-align:left;vertical-align:top}.ok{color:#137333}.bad{color:#c5221f}.na{color:#8a90a0}pre{white-space:pre-wrap;font:13px/1.5 inherit;max-height:340px;overflow:auto;background:#f6f7fa;padding:10px;border-radius:8px}</style></head><body>
<header><h1>제안 패키지 · ${esc(r.client)} — ${esc(r.event)}</h1><div>${esc(r.venue)} · Booth ${esc(r.boothNo)} · ${esc(r.exhibition.start)} ~ ${esc(r.exhibition.end)} · Checks ${pass} pass · ${fail} fail · ${na} n/a</div></header>
<main>
${card('Captain cover note', '공통 · Captain Elan', `<pre>${esc(cover)}</pre>`)}
${card('Requirements table', '마이스사업본부 · MICE Elan', `<p><a href="${esc(rel(join(b.outDir, 'mice', 'requirements.md')))}">requirements.md</a> · <a href="${esc(rel(join(b.outDir, 'mice', 'requirements.json')))}">json</a></p><table><tr><td>Booth</td><td>${r.booth.widthM}×${r.booth.depthM} m = ${r.booth.areaM2} ㎡ · ≤ ${r.booth.maxHeightM} m</td></tr><tr><td>Budget</td><td>${krw(r.budgetKrw)} KRW</td></tr><tr><td>Due</td><td>${esc(r.proposalDue)}</td></tr><tr><td>Key message</td><td>${esc(r.keyMessage)}</td></tr></table>`)}
${card('Proposal draft', '마이스사업본부 · MICE Elan', `<p><a href="${esc(rel(join(b.outDir, 'mice', 'proposal-draft.md')))}">proposal-draft.md</a></p><pre>${esc((b.proposal ?? '').slice(0, 2400))}</pre>`)}
${card('Booth image — concept', '디자인사업본부 · Design Elan', img(b.boothV1, '«no image»'))}
${card('Booth image — partial edit', '디자인사업본부 · Design Elan', `${img(b.boothV2, '«no image»')}<p>${esc(b.editNote ?? '')}</p>`)}
${card('Booth 3D mock-up', '디자인사업본부 · Design Elan', `${img(b.shot3d)}<p><a href="${esc(rel(b.app3d))}">Open the 3D app</a> (drag to rotate)</p>`)}
${card('Budget & schedule (Excel, formulas kept)', '행정 · Admin Elan', b.sheet ? `<p><a href="${esc(rel(b.sheet.file))}">budget-schedule.xlsx</a> · <a href="${esc(rel(b.sheet.preview))}">formula preview</a></p><table><tr><td>Total (VAT excl.)</td><td>${krw(b.sheet.total)} KRW</td></tr><tr><td>VAT</td><td>${krw(b.sheet.vat)} KRW</td></tr><tr><td>Formulas</td><td>${b.sheet.formulas} (XLOOKUP · SUMIFS · WORKDAY · IF)</td></tr></table>` : '<p class="na">not produced</p>')}
${card('Promo video', '공통 · Promo Elan', promoMp4 && existsSync(promoMp4) ? `<video src="${esc(rel(promoMp4))}" controls poster="${esc(rel(typeof b.promo?.poster === 'string' ? b.promo.poster : ''))}"></video>` : `<p class="na">${esc(String(b.promo?.need ?? 'not produced'))}</p>`)}
${card('RFP check table (captain)', '공통 · Captain Elan', `<table><tr><th>Check</th><th>Expected</th><th>Observed</th><th></th></tr>${checks.map((c) => `<tr><td>${esc(c.area)}</td><td>${esc(c.expected)}</td><td>${esc(c.observed)}</td><td class="${c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'na'}">${c.ok === true ? 'pass' : c.ok === false ? 'fail' : 'n/a'}</td></tr>`).join('')}</table>`)}
</main></body></html>`;
}

// ── the registry — LLM nodes (Elans think) ⊕ the captain's judge; deterministic steps are `cmd:` code nodes (code-steps.ts) ──
const ok = (result: unknown): InProcessHandlerResult => ({ ok: true, outcome: 'ok', result });
const failed = (why: string): InProcessHandlerResult => ({ ok: false, outcome: 'fail', result: { reason: why } });
const elanOfNode = (b: Bag, node: string) => ELANS[b.laneOf(node)];

export function createKdHandlers(bag: Bag): InProcessHandlerRegistry {
  const { log } = bag;
  const handoff = (fromNode: string, toNode: string, artifact: string | undefined, note: string) =>
    log.emit({ kind: 'handoff', lane: bag.laneOf(toNode), node: toNode, from: { elan: elanOfNode(bag, fromNode).id, node: fromNode }, to: { elan: elanOfNode(bag, toNode).id, node: toNode },
      ...(artifact ? { artifact } : {}), note });
  const artifact = (node: string, path: string, note: string, preview?: string) =>
    log.emit({ kind: 'artifact.produced', lane: bag.laneOf(node), node, artifact: path, ...(preview || /\.(png|jpe?g|webp|mp4)$/iu.test(path) ? { preview: preview ?? path } : {}), note });
  const need = (node: string, why: string) => { bag.needs.push(`${node}: ${why}`); log.emit({ kind: 'need', lane: bag.laneOf(node), node, note: why }); };
  const dir = (lane: string) => { const d = join(bag.outDir, lane); mkdirSync(d, { recursive: true }); return d; };
  const req = () => loadBag(bag).req!;

  const handlers: Record<string, InProcessHandler> = {
    'watch-rfp': () => {
      const path = join(dir('mice'), basename(bag.rfpPath));
      copyFileSync(bag.rfpPath, path);
      artifact('watch-rfp', path, 'Received the RFP for the proposal');
      return ok({ rfp: path });
    },
    // LLM · 마이스 — RFP → requirements JSON (the code node rfp-crosscheck checks its numbers against the RFP text)
    'rfp-analyze': async () => {
      const d = dir('mice');
      const r = await thinkJson<Requirements>(bag, 'mice', 'rfp-analyze', [
        'You are the MICE team Elan of an exhibition/event planning company. Analyze the RFP below (Korean) and return ONE JSON object exactly in this shape (values from the RFP; dates ISO; money in KRW numbers; sizes in metres; `sources` maps fields to the RFP page like "p.3"):',
        REQ_SHAPE, 'Keep names in Korean as written; clientEn/eventEn in English. List every required zone, deliverable, evaluation item and constraint.', '', '--- RFP ---', bag.rfpText]);
      writeFileSync(join(d, 'requirements.json'), `${JSON.stringify(r, null, 2)}\n`);
      writeFileSync(join(d, 'requirements.md'), requirementsMarkdown(r));
      artifact('rfp-analyze', join(d, 'requirements.md'), `requirements table · ${r.zones.length} zones · ${r.deliverables.length} deliverables · ${r.evaluation.length} evaluation items`);
      handoff('rfp-analyze', 'rfp-crosscheck', join(d, 'requirements.json'), 'requirements → number cross-check (code)');
      return ok({ requirements: join(d, 'requirements.json') });
    },
    // LLM · 마이스 — proposal draft
    'proposal-draft': async () => {
      const r = req(); const d = dir('mice');
      const text = await think(bag, 'mice', 'proposal-draft', [
        'You are the MICE team Elan writing a Korean exhibition booth proposal draft for the RFP requirements below.',
        'Write Markdown in Korean: title; a one-line concept that states the client key message verbatim; a table of contents ordered by evaluation points (highest first, show the points); then the FULL draft of the highest-weight section (about 400–600 Korean characters) and 3 bullet points for every other section. Use only facts from the requirements (sizes, dates, budget). No placeholders like [TBD].',
        '', '--- requirements.json ---', JSON.stringify(r, null, 2)]);
      writeFileSync(join(d, 'proposal-draft.md'), `${text.trim()}\n`);
      artifact('proposal-draft', join(d, 'proposal-draft.md'), `proposal draft · ${text.trim().length} chars · TOC by evaluation points`);
      return ok({ proposal: join(d, 'proposal-draft.md') });
    },
    // LLM + tool · 디자인 — image prompt → Higgsfield gpt_image_2
    'booth-image': async () => {
      const r = req(); const d = dir('design');
      const plan = await thinkJson<{ prompt: string; why: string }>(bag, 'design', 'booth-image-prompt', [
        'You are the Design team Elan of an exhibition company. Write ONE English image-generation prompt for a photoreal 16:9 concept render of this exhibition booth, from the RFP requirements below: booth type and size, height limit, required zones, brand colours, the product line, the event atmosphere. Fictional brand — show the brand name text only as given (clientEn), no other logos or real brands.',
        'Return JSON {"prompt": "...", "why": "one Korean sentence: which RFP requirements the image shows"}.', '', JSON.stringify(r, null, 2)]);
      const hf = await higgsfield(bag, 'design', 'gpt_image_2', ['--prompt', plan.prompt, '--aspect_ratio', '16:9', '--resolution', '1k'], join(d, 'booth-v1.png'));
      if (!hf.ok) { need('booth-image', hf.need!); return failed(hf.need!); }
      artifact('booth-image', hf.file!, `booth concept (gpt_image_2 · ${hf.credits} credits) — ${plan.why}`);
      handoff('booth-image', 'edit-request', hf.file, 'concept image → the person reviews it (partial edit request)');
      return ok({ image: hf.file, credits: hf.credits });
    },
    // LLM · 행정 — line items · unit prices · milestones (the code node workbook-write turns them into live formulas)
    'budget-plan': async () => {
      const r = req(); const d = dir('admin');
      const plan = await thinkJson<{ items: LineItem[]; milestones: Milestone[]; contingencyPct: number }>(bag, 'admin', 'budget-plan', [
        'You are the admin/finance Elan of a Korean exhibition company. From the RFP requirements below, produce the cost lines and the back-calculated schedule for the booth project.',
        'Return ONE JSON object: {"items":[{"category":"디자인·시공|영상·전기|운영 인력|홍보물|기타","item":"Korean item name (unique)","qty": number or "area" (use "area" for per-㎡ floor/construction lines),"unit":"㎡|식|명·일|개|건","unitPriceKrw": number,"basis":"Korean one-line basis"}], "milestones":[{"task":"Korean","owner":"마이스|디자인|행정|시공사","workdays": number,"before":"proposal|install|exhibition"}], "contingencyPct": number}.',
        'Use realistic Korean 2027 market unit prices. The total including contingency must stay within the budget (VAT excluded). 10–16 items; 6–9 milestones (proposal writing before the proposal due date, design/build/print/video before install).',
        '', JSON.stringify({ booth: r.booth, budgetKrw: r.budgetKrw, vatIncluded: r.vatIncluded, exhibition: r.exhibition, install: r.install, proposalDue: r.proposalDue, zones: r.zones, deliverables: r.deliverables, constraints: r.constraints, goals: r.goals }, null, 2)]);
      writeFileSync(join(d, 'budget-plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
      artifact('budget-plan', join(d, 'budget-plan.json'), `budget plan · ${plan.items.length} lines · ${plan.milestones.length} milestones · contingency ${plan.contingencyPct}%`);
      handoff('budget-plan', 'workbook-write', join(d, 'budget-plan.json'), 'line items → Excel with formulas (code)');
      return ok({ plan: join(d, 'budget-plan.json') });
    },
    // LLM (sees the image) + tool · 디자인 — the person's edit request (HITL node) or the Elan's own RFP-based pick → partial edit
    'booth-image-edit': async () => {
      const r = req(); const d = dir('design');
      if (!bag.boothV1) { need('booth-image-edit', 'no concept image to edit (booth-image did not produce one)'); return ok({ edited: false, reason: 'no concept image' }); }
      const human = existsSync(join(d, 'edit-request.json')) ? JSON.parse(readFileSync(join(d, 'edit-request.json'), 'utf8')) as { text?: string; by?: string } : {};
      if (human.text) handoff('edit-request', 'booth-image-edit', join(d, 'edit-request.json'), `the person's edit request → Design Elan: «${human.text}»`);
      const plan = await thinkJson<{ edit: string; change: string }>(bag, 'design', 'booth-image-edit-plan', [
        'You are the Design team Elan. The attached image is the booth concept. Compare it with the RFP requirements below.',
        human.text ? `The client asked for this partial edit (Korean): «${human.text}». Turn exactly that into the edit — everything else must stay the same.`
          : 'Choose ONE partial edit the client would ask for (e.g. booth number sign, brand colour on a wall/floor, the wheelchair ramp, the LED wall content, removing a wrong element) — everything else must stay the same.',
        'Return JSON {"edit": "English edit instruction for an image-edit model: what to change and that everything else stays identical", "change": "one Korean sentence describing the change and the reason"}.', '',
        JSON.stringify({ booth: r.booth, boothNo: r.boothNo, zones: r.zones, brandColors: r.brandColors, clientEn: r.clientEn, keyMessage: r.keyMessage, constraints: r.constraints }, null, 2)],
      { files: [bag.boothV1] });
      const model = process.env.KD_EDIT_MODEL ?? 'nano_banana_2';
      const hf = await higgsfield(bag, 'design', model, ['--prompt', plan.edit, '--image', bag.boothV1], join(d, 'booth-v2.png'));
      writeFileSync(join(d, 'booth-image-edit.json'), `${JSON.stringify({ ...plan, requestedBy: human.by ?? 'Design Elan', request: human.text ?? null, model }, null, 2)}\n`);
      if (!hf.ok) { need('booth-image-edit', hf.need!); return ok({ edited: false }); }
      artifact('booth-image-edit', hf.file!, `partial edit v2 (${model} · ${hf.credits} credits) — ${plan.change}`);
      handoff('booth-image-edit', 'booth-3d-layout', hf.file, 'edited image → 3D mock-up (LED wall texture)');
      handoff('booth-image-edit', 'promo-video', hf.file, 'edited image → promo shots');
      return ok({ image: hf.file, change: plan.change });
    },
    // LLM · 디자인 — 3D layout JSON from the RFP sizes (the code node booth-3d-render builds the three.js app and the screenshot)
    'booth-3d-layout': async (ctx) => {
      const self = ctx.nodeId;
      const r = req(); const d = join(dir('design'), 'booth-3d'); mkdirSync(d, { recursive: true });
      const sendBackPath = join(d, 'send-back.json');
      const sentBack = existsSync(sendBackPath) && existsSync(join(d, 'layout.json')) ? JSON.parse(readFileSync(sendBackPath, 'utf8')) as { checks: Array<Check & { why: string }> } : null;
      const prevLayout = sentBack ? (JSON.parse(readFileSync(join(d, 'layout.json'), 'utf8')) as { layout: Layout }).layout : null;
      const layout = await thinkJsonAs<Layout>(bag, 'design', [
        'You are the Design team Elan turning the booth concept into a 3D mock-up. Lay out the booth on a plan with origin at the front-left corner: x along the width (0..widthM), z along the depth (0..depthM), sizes in metres, heights h in metres.',
        'Return ONE JSON object {"widthM","depthM","maxHeightM","floorColor":"#hex","headerText":"","zones":[{"name":"Korean zone name","kind":"desk|experience|display|meeting|storage|led|ramp","x","z","w","d","h","color":"#hex optional"}]}.',
        'Every required zone of the RFP must appear with its required size; the LED wall is a thin box (d or w 0.3) with its width from the RFP; walls/LED/meeting room must not exceed the height limit; zones inside the booth and not overlapping (the ramp sits just outside the front edge).',
        ...(sentBack ? ['', 'The captain sent your previous layout back. Fix exactly these failed checks and keep the rest:', JSON.stringify(sentBack.checks.map((c) => ({ check: c.area, expected: c.expected, observed: c.observed, why: c.why })), null, 2), '', 'Your previous layout:', JSON.stringify(prevLayout, null, 2)] : []),
        '', JSON.stringify({ booth: r.booth, zones: r.zones, brandColors: r.brandColors, constraints: r.constraints }, null, 2)], {}, sentBack ? 'booth-3d-layout-rework' : 'booth-3d-layout');
      const checks = checkLayout(layout, r);
      writeFileSync(join(d, 'layout.json'), `${JSON.stringify({ layout, checks }, null, 2)}\n`);
      artifact(self, join(d, 'layout.json'), `3D layout${sentBack ? ' v2 (after the captain\'s send-back)' : ''} · ${layout.zones.length} zones · layout checks ${checks.filter((c) => c.ok).length}/${checks.length}`);
      handoff(self, 'booth-3d-render', join(d, 'layout.json'), 'layout → three.js app + screenshot (code)');
      return ok({ layout: join(d, 'layout.json') });
    },
    // LLM + tools · 홍보 — storyboard and copy (brain) → Higgsfield clips · Epidemic music · HyperFrames typography
    'promo-video': async () => {
      const r = req(); const d = dir('promo');
      const done = (res: Record<string, unknown>) => { writeFileSync(join(d, 'result.json'), `${JSON.stringify(res, null, 2)}\n`); bag.promo = res; };
      if (bag.input.noPromo) { need('promo-video', 'promo skipped (--no-promo)'); done({ need: 'skipped' }); return ok({ skipped: true }); }
      if (bag.input.fixtures) {
        const rec = bag.input.replay ? join(bag.input.replay, 'promo', 'promo-16x9.mp4') : '';
        if (rec && existsSync(rec)) {
          for (const f of ['promo-16x9.mp4', 'promo-9x16.mp4', 'poster.png', 'storyboard.json']) if (existsSync(join(bag.input.replay!, 'promo', f))) copyFileSync(join(bag.input.replay!, 'promo', f), join(d, f));
          done({ mp4: join(d, 'promo-16x9.mp4'), mp4Vertical: join(d, 'promo-9x16.mp4'), poster: join(d, 'poster.png'), storyboard: join(d, 'storyboard.json'), replay: true });
          artifact('promo-video', join(d, 'promo-16x9.mp4'), 'promo video (recorded run)');
          return ok(bag.promo);
        }
        need('promo-video', 'replay: no recorded promo'); done({ need: 'replay: no recorded promo' }); return ok({ skipped: true });
      }
      let makePromo: typeof import('./promo.js').makePromo;
      try { ({ makePromo } = await import('./promo.js')); } catch (e) { need('promo-video', `promo module unavailable: ${(e as Error).message}`); done({ need: 'promo module unavailable' }); return ok({ skipped: true }); }
      const image = bag.boothV2 ?? bag.boothV1;
      if (!image) { need('promo-video', 'no booth image for the promo shots'); done({ need: 'no booth image' }); return ok({ skipped: true }); }
      let n = 0;
      const brain = (prompt: string) => think(bag, 'promo', `promo-storyboard${n++ ? `-${n}` : ''}`, prompt, { files: [image] });
      const res = await makePromo({ outDir: d, boothImage: image, extraImages: [bag.boothV1].filter((x): x is string => !!x && x !== image && existsSync(x)),
        brief: { client: r.client, clientEn: r.clientEn, event: r.event, eventEn: r.eventEn, dates: `${r.exhibition.start} – ${r.exhibition.end}`, venue: r.venue, booth: r.boothNo,
          keyMessage: r.keyMessage, subMessages: r.goals.slice(0, 2), cta: r.goals.find((g) => /웰컴|등록/u.test(g)) ?? '부스에서 직접 체험하세요', tone: 'bright, warm, premium home-tech' },
        brain, maxClips: Number(process.env.KD_PROMO_CLIPS ?? 3), vertical: true,
        emit: (e) => {
          if (e.kind === 'credits') { bag.credits += e.credits ?? 0; log.emit({ kind: 'credits', lane: 'promo', node: 'promo-video', note: e.note, data: { credits: e.credits } }); }
          else if (e.kind === 'need') need('promo-video', e.note);
          else if (e.kind === 'artifact' && e.path) artifact('promo-video', e.path, e.note);
          else log.emit({ kind: 'signal', lane: 'promo', node: 'promo-video', note: e.note });
        } });
      done(res as unknown as Record<string, unknown>);
      if (res.mp4) artifact('promo-video', res.mp4, `promo video 16:9 · ${res.clips.length} Higgsfield clips · music ${res.music ? `${res.music.title} — ${res.music.artist}` : 'none'} · ${res.creditsUsed} credits`, res.poster ?? res.mp4);
      return res.ok ? ok({ mp4: res.mp4 ?? null }) : failed(res.needs.join(' · ') || 'no promo produced');
    },
    // JUDGE (deterministic) · 캡틴 — 20 cross-department and RFP checks → ok | conflict
    'consistency': async () => {
      loadBag(bag);
      const d = dir('package'); bag.packageDir = d;
      log.emit({ kind: 'captain.aggregate', lane: 'captain', node: 'consistency', note: 'collecting department outputs into one proposal package', data: {
        mice: ['mice/requirements.md', 'mice/proposal-draft.md'], design: [bag.boothV1, bag.boothV2, bag.app3d, bag.shot3d].filter(Boolean).map((p) => relative(bag.outDir, p!)),
        admin: bag.sheet ? [relative(bag.outDir, bag.sheet.file)] : [], promo: typeof bag.promo?.mp4 === 'string' ? [relative(bag.outDir, bag.promo.mp4)] : [] } });
      const checks = consistencyChecks(bag);
      for (const c of checks) log.emit({ kind: 'captain.consistency-check', lane: 'captain', node: 'consistency', note: `${c.ok === true ? 'pass' : c.ok === false ? 'FAIL' : 'n/a '} · ${c.area} — expected ${c.expected} · observed ${c.observed}`, data: c });
      writeFileSync(join(d, 'checks.json'), `${JSON.stringify({ checks, resolutions: [] }, null, 2)}\n`);
      const fails = checks.filter((c) => c.ok === false);
      for (const c of fails) log.emit({ kind: 'captain.conflict-detected', lane: 'captain', node: 'consistency', note: `${c.area}: ${c.observed} ≠ ${c.expected} (${c.departments.join(' × ')})`, data: c });
      const pass = checks.filter((c) => c.ok === true).length;
      log.emit({ kind: 'verify', lane: 'captain', node: 'consistency', note: `package checked: ${pass} pass · ${fails.length} fail · ${checks.length - pass - fails.length} n/a`, artifact: join(d, 'checks.json'), data: { pass, fail: fails.length } });
      return { ok: true, outcome: fails.length ? 'conflict' : 'ok', result: { pass, fail: fails.length } };
    },
    // LLM decision (closed choice) · 캡틴 — only on the judge's `conflict` exit
    'resolve-conflicts': async () => {
      const p = join(bag.outDir, 'package', 'checks.json');
      const doc = JSON.parse(readFileSync(p, 'utf8')) as { checks: Check[]; resolutions: unknown[] };
      const conflicts = doc.checks.filter((c) => c.ok === false);
      const decided = await thinkJson<{ resolutions: Array<{ check: string; choice: 'use-rfp-value' | 'accept-with-note' | 'send-back'; why: string }> }>(bag, 'captain', 'resolve-conflicts', [
        'You are the captain Elan of an event-prep team. These cross-department checks of the proposal package failed. For each, choose exactly one of: "use-rfp-value" (the RFP is the source of truth; the package states the RFP value and flags the artifact), "accept-with-note" (harmless difference; note it), "send-back" (the department must redo it before the client sees it).',
        'Return JSON {"resolutions":[{"check":"<id>","choice":"...","why":"one Korean sentence"}]}.', '', JSON.stringify(conflicts, null, 2)]);
      const allowed = new Set(['use-rfp-value', 'accept-with-note', 'send-back']);
      const res = (decided.resolutions ?? []).filter((x) => allowed.has(x.choice));
      for (const x of res) log.emit({ kind: 'captain.conflict-resolved', lane: 'captain', node: 'resolve-conflicts', note: `${x.check} → ${x.choice} — ${x.why}`, data: x });
      writeFileSync(p, `${JSON.stringify({ ...doc, resolutions: res }, null, 2)}\n`);
      // a design conflict sent back goes to the Design Elan once (graph edge send-back → booth-3d-layout · max_visits 2)
      const designBack = res.filter((x) => x.choice === 'send-back' && conflicts.find((c) => c.id === x.check)?.departments.includes('DESIGN'));
      const firstRound = !existsSync(join(bag.outDir, 'design', 'booth-3d', 'send-back.json'));
      if (designBack.length && firstRound) {
        writeFileSync(join(bag.outDir, 'design', 'booth-3d', 'send-back.json'), `${JSON.stringify({ checks: designBack.map((x) => ({ ...x, ...conflicts.find((c) => c.id === x.check) })) }, null, 2)}\n`);
        log.emit({ kind: 'handoff', lane: 'design', node: 'booth-3d-rework', from: { elan: ELANS.captain.id, node: 'resolve-conflicts' }, to: { elan: ELANS.design.id, node: 'booth-3d-rework' }, note: `captain sends back to the Design Elan: ${designBack.map((x) => x.check).join(', ')}`, data: { kind: 'fix' } });
        return { ok: true, outcome: 'send-back', result: { sentBack: designBack.map((x) => x.check) } };
      }
      return ok({ resolutions: res.length });
    },
    // LLM · 캡틴 — cover note of the package (facts from checks.json only)
    'cover-note': async () => {
      loadBag(bag);
      const doc = JSON.parse(readFileSync(join(bag.outDir, 'package', 'checks.json'), 'utf8')) as { checks: Check[]; resolutions: unknown[] };
      const cover = await think(bag, 'captain', 'cover-note', [
        'You are the captain Elan. Write a short Korean cover note (8–12 lines, plain text, no Markdown headings) for the client proposal package: what is inside (one line per department output), the cross-department check result (counts and any failed item with its resolution), and what a human must review before sending. Facts only from the JSON below.',
        '', JSON.stringify({ client: bag.req!.client, event: bag.req!.event, boothNo: bag.req!.boothNo, checks: doc.checks.map((c) => ({ area: c.area, ok: c.ok, observed: c.observed })), resolutions: doc.resolutions,
          artifacts: { proposal: !!bag.proposal, boothV1: !!bag.boothV1, boothV2: !!bag.boothV2, app3d: !!bag.app3d, sheet: !!bag.sheet, promo: typeof bag.promo?.mp4 === 'string' }, needs: bag.needs }, null, 2)]);
      writeFileSync(join(bag.outDir, 'package', 'cover-note.txt'), `${cover.trim()}\n`);
      artifact('cover-note', join(bag.outDir, 'package', 'cover-note.txt'), 'captain cover note');
      return ok({ cover: join(bag.outDir, 'package', 'cover-note.txt') });
    },
  };
  return handlers;
}
export const homeDir = homedir;
