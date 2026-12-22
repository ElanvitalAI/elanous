// ELAN-CAPTAIN-DECOMPOSE (P0 · 대표 12-06 20:3x) — a mission line becomes the organ's units by its captain's one LLM turn, with the
// project facts it read cited line by line. Numbers and brains = graphs/policies/elan-captain.yaml.
//
// S: `eln elan organs --run` needed a units file a person wrote; Booth Studio M2 (12-07) starts from one line in the desktop chat.
// C: the split is the captain's act and must say what it read (CONTEXT-INDEX · final-email · nurion-sample …) — not a hint we wrote.
// Q: the smallest piece that turns «mission line ⊕ organ ⊕ project folder» into checked units with evidence?
// A: pure prompt ⊕ pure parse/verify here; the one LLM port is given (catalog steps by profile). A unit whose role is not a task
//    member, a duplicate id, an unsafe check path or a cite of a line that was never shown is refused — the record keeps why.
//
// 세 얼굴: 관측 = the organ line `captain.decomposed` { model · units · cites · refused } ⊕ <organ>/decompositions/<stamp>.json /
//          판단 근거 = the cites (file:line of what the captain read) / 수복과 인계 = no valid unit → the run stops before forming
//          with the parse errors (the person sees why · no guessed units).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { CopilotCheck } from '../../copilot/event-schema.js';
import type { OrganSpec } from './spec.js';

/** A catalog route id (graphs/policies/llm/catalog.yaml) — the catalog names its provider and model. */
export interface CaptainStep { readonly route: string }
export interface CaptainPolicy {
  readonly maxUnits: number; readonly maxTokens: number; readonly timeoutMs: number;
  readonly context: { readonly index: string; readonly filesMax: number; readonly headBytes: number; readonly sectionBytes: number; readonly fileBytes: number };
  readonly defaultDoneWhen: Readonly<Record<string, readonly string[]>>;
  readonly profiles: Readonly<Record<string, { readonly captain: readonly CaptainStep[]; readonly members: Readonly<Record<string, string>> }>>;
}

export const CAPTAIN_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/elan-captain.yaml');

export function parseCaptainPolicy(text: string): CaptainPolicy {
  const d = parseYaml(text) as Record<string, any>;
  if (d?.version !== 1) throw new Error('elan-captain.yaml: version must be 1');
  const dc = d.decompose ?? {};
  const pos = (v: unknown, k: string): number => { if (typeof v !== 'number' || !(v > 0)) throw new Error(`elan-captain.yaml: decompose.${k} must be > 0`); return v; };
  const profiles: Record<string, { captain: CaptainStep[]; members: Record<string, string> }> = {};
  for (const [name, p] of Object.entries((d.profiles ?? {}) as Record<string, any>)) {
    const steps = Array.isArray(p?.captain) ? p.captain.filter((s: any) => typeof s?.route === 'string' && s.route).map((s: any) => ({ route: String(s.route) })) : [];
    if (!steps.length) throw new Error(`elan-captain.yaml: profiles.${name}.captain needs at least one { route }`);
    profiles[name] = { captain: steps, members: Object.fromEntries(Object.entries(p?.members ?? {}).filter(([, v]) => typeof v === 'string')) as Record<string, string> };
  }
  if (!profiles.hq) throw new Error('elan-captain.yaml: profiles.hq is required');
  return {
    maxUnits: pos(dc.max_units, 'max_units'), maxTokens: pos(dc.max_tokens, 'max_tokens'), timeoutMs: pos(dc.timeout_ms, 'timeout_ms'),
    context: { index: String(dc.context?.index ?? 'CONTEXT-INDEX.md'), filesMax: pos(dc.context?.files_max, 'context.files_max'), headBytes: pos(dc.context?.head_bytes, 'context.head_bytes'), sectionBytes: pos(dc.context?.section_bytes, 'context.section_bytes'), fileBytes: pos(dc.context?.file_bytes, 'context.file_bytes') },
    defaultDoneWhen: Object.fromEntries(Object.entries(dc.default_done_when ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : []])),
    profiles,
  };
}
export const loadCaptainPolicy = (path = CAPTAIN_POLICY_PATH): CaptainPolicy => parseCaptainPolicy(readFileSync(path, 'utf8'));

/** profile `auto`: codex-only when the only LLM provider the person configured is the Codex subscription, else hq. */
export function pickProfile(requested: string | null | undefined, configuredProviders: readonly string[], policy: CaptainPolicy): string {
  if (requested && requested !== 'auto') { if (!policy.profiles[requested]) throw new Error(`no captain profile ${requested}`); return requested; }
  const others = configuredProviders.filter(p => p && p !== 'openai-codex' && p !== 'codex');
  return configuredProviders.length > 0 && others.length === 0 && policy.profiles['codex-only'] ? 'codex-only' : 'hq';
}

export interface ContextSection { readonly heading: string; readonly startLine: number; readonly endLine: number; readonly bytes: number }
export interface ContextFile {
  readonly file: string; readonly lines: readonly string[]; readonly lineNumbers?: readonly number[];
  readonly sections?: readonly ContextSection[]; readonly fallbackReason?: string;
}

/** UTF-8 prefix that never emits an incomplete character. */
function bytePrefix(text: string, limit: number): string {
  let out = ''; let used = 0;
  for (const char of text) { const n = Buffer.byteLength(char); if (used + n > limit) break; out += char; used += n; }
  return out;
}

/** Read the index and linked files, selecting headings by section number then word overlap. */
export function projectContext(folder: string, policy: CaptainPolicy, mission = ''): ContextFile[] {
  const out: ContextFile[] = [];
  const index = join(folder, policy.context.index);
  if (!existsSync(index)) return out;
  const words = (s: string): Set<string> => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const missionWords = words(mission.replace(/§\s*\d+[a-z]{0,2}(?:\.\d+[a-z]{0,2})*(?!\d)/giu, ''));
  const numbers = (s: string): string[] => [...s.toLowerCase().matchAll(/§\s*(\d+[a-z]{0,2}(?:\.\d+[a-z]{0,2})*)(?!\d)/gu)].map(m => m[1]!);
  const missionNumbers = new Set(numbers(mission));
  const select = (file: string, text: string): ContextFile => {
    const fallback = (reason?: string): ContextFile => ({ file, lines: bytePrefix(text.slice(0, policy.context.headBytes), policy.context.fileBytes).split('\n'), sections: [], ...(reason ? { fallbackReason: reason } : {}) });
    const lines = text.split('\n');
    const headings: { heading: string; start: number; level: number; number: number; overlap: number }[] = [];
    let fence: { char: string; length: number } | undefined;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      const fm = /^ {0,3}(`{3,}|~{3,})/u.exec(l);
      if (fm) { const mark = fm[1]!; if (!fence) fence = { char: mark[0]!, length: mark.length }; else if (mark[0] === fence.char && mark.length >= fence.length && /^ {0,3}(?:`+|~+)\s*$/u.test(l)) fence = undefined; continue; }
      if (fence || !/^ {0,3}#{1,6}(?:\s+|$)/u.test(l)) continue;
      const headingWords = words(l.replace(/§\s*\d+[a-z]{0,2}(?:\.\d+[a-z]{0,2})*(?!\d)/giu, ''));
      const plainNumber = /^ {0,3}#{1,6}\s+(\d+[a-z]{0,2}(?:\.\d+[a-z]{0,2})*)(?!\d)(?=\s|[.)、:]|$)/u.exec(l.toLowerCase())?.[1];
      headings.push({ heading: l, start: i, level: /^ {0,3}(#+)/u.exec(l)![1]!.length, number: [...numbers(l), ...(plainNumber ? [plainNumber] : [])].some(n => missionNumbers.has(n)) ? 1 : 0, overlap: [...headingWords].filter(w => missionWords.has(w)).length });
    }
    if (fence) return fallback('section split failed: unclosed code fence');
    if (!headings.length) return fallback('section split failed: no markdown headings');
    const ranked = headings.map((h, i) => ({ ...h, end: headings.slice(i + 1).find(next => next.level <= h.level)?.start ?? lines.length }))
      .filter(h => h.number || h.overlap).sort((a, b) => b.number - a.number || b.overlap - a.overlap || a.start - b.start);
    if (!ranked.length) return fallback();
    const selected: { heading: string; startLine: number; endLine: number; bytes: number; lines: string[] }[] = [];
    let used = 0;
    for (const h of ranked) {
      let sectionUsed = 0;
      for (let start = h.start; start < h.end;) {
        if (selected.some(s => start + 1 >= s.startLine && start + 1 <= s.endLine)) { start++; continue; }
        let end = start + 1;
        while (end < h.end && !selected.some(s => end + 1 >= s.startLine && end + 1 <= s.endLine)) end++;
        const separator = selected.length ? 1 : 0;
        const limit = Math.min(policy.context.sectionBytes - sectionUsed, policy.context.fileBytes - used - separator);
        if (limit <= 0) break;
        const content = bytePrefix(lines.slice(start, end).join('\n'), limit).replace(/\n$/u, '');
        if (content) {
          const selectedLines = content.split('\n');
          const bytes = Buffer.byteLength(content);
          selected.push({ heading: h.heading, startLine: start + 1, endLine: start + selectedLines.length, bytes, lines: selectedLines });
          used += bytes + separator;
          sectionUsed += bytes + 1;
        }
        start = end;
      }
    }
    if (!selected.length) return fallback('section selection failed: byte budget too small');
    selected.sort((a, b) => a.startLine - b.startLine);
    return { file, lines: selected.flatMap(s => s.lines), lineNumbers: selected.flatMap(s => s.lines.map((_, i) => s.startLine + i)), sections: selected.map(({ lines: _lines, ...section }) => section) };
  };
  const text = readFileSync(index, 'utf8');
  out.push(select(policy.context.index, text));
  const seen = new Set<string>();
  for (const m of text.matchAll(/`(context\/[^`\s*]+?\.(?:md|json|yaml|csv|txt))`/gu)) {
    const rel = normalize(m[1]!);
    if (rel.startsWith('..') || seen.has(rel)) continue;
    const p = join(folder, rel);
    if (!existsSync(p) || !statSync(p).isFile()) continue;
    seen.add(rel);
    out.push(select(rel, readFileSync(p, 'utf8')));
    if (out.length > policy.context.filesMax) break;
  }
  return out;
}

export function decomposePrompt(mission: string, spec: OrganSpec, context: readonly ContextFile[], policy: CaptainPolicy): { system: string; user: string } {
  const roles = spec.members.filter(m => m.kind === 'task').map(m => `- ${m.role}: ${m.duty ?? ''}${m.template ? ` (template ${m.template})` : ''}`);
  const staged = spec.members.some(m => m.after?.length);
  const ctx = context.map(c => `=== ${c.file}\n${c.lines.map((l, i) => `${c.lineNumbers?.[i] ?? i + 1}| ${l}`).join('\n')}`).join('\n\n');
  return {
    system: [
      `You are the captain Elan of the organ «${spec.id}». Split the mission into at most ${policy.maxUnits} ${staged ? 'department units' : 'independent units, one per part a department Elan can finish alone'}.`,
      ...(staged ? ['Plan exactly one unit for every listed task role. Each downstream role will be given its predecessors’ artifacts, so do not guess their results.'] : []),
      'Read ONLY the project files shown. Cite what you used as "file:line" exactly as numbered. Do not invent facts the files do not state.',
      'Answer with ONE JSON object and nothing else:',
      '{"units":[{"id":"kebab-id","role":"<one of the roles>","title":"short name","goal":"what this Elan must produce, with the facts it needs","files":["relative/path"]?,"doneWhen":["probe:…"]?,"checks":[{"id":"…","kind":"file","path":"relative/path","contains":"…"}]?}],"cites":["file:line", …],"why":"one line"}',
    ].join('\n'),
    user: `Mission: ${mission}\n\nRoles (role: duty):\n${roles.join('\n')}\n\nProject files:\n${ctx || '(none)'}`,
  };
}

export interface DecomposedUnit { readonly files?: readonly string[]; readonly id: string; readonly role: string; readonly title: string; readonly goal: string; readonly doneWhen?: readonly string[]; readonly checks?: readonly CopilotCheck[] }
export interface Decomposition { readonly units: DecomposedUnit[]; readonly cites: string[]; readonly refusedCites: string[]; readonly refused: string[]; readonly why: string }

/** Parse ⊕ verify the captain's answer against the organ and what was shown (pure). */
export function parseDecomposition(text: string, spec: OrganSpec, context: readonly ContextFile[], policy: CaptainPolicy,
  deliverableOf: (role: string) => string, parseCheck: (x: unknown, i: number) => CopilotCheck | null): Decomposition {
  const m = /\{[\s\S]*\}/u.exec(text)?.[0];
  let j: { units?: unknown; cites?: unknown; why?: unknown } = {};
  try { j = m ? JSON.parse(m) : {}; } catch { j = {}; }
  const roles = new Set(spec.members.filter(x => x.kind === 'task').map(x => x.role));
  const refused: string[] = []; const units: DecomposedUnit[] = []; const ids = new Set<string>();
  for (const [i, u] of (Array.isArray(j.units) ? j.units : []).entries()) {
    const o = (u ?? {}) as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id.trim().toLowerCase().replace(/[^a-z0-9-]+/gu, '-').slice(0, 48) : '';
    const role = typeof o.role === 'string' ? o.role : '';
    const goal = typeof o.goal === 'string' ? o.goal.trim() : '';
    if (!id || !goal) { refused.push(`unit ${i}: id and goal are required`); continue; }
    if (!roles.has(role)) { refused.push(`unit ${id}: role «${role}» is not a task member of ${spec.id}`); continue; }
    if (ids.has(id)) { refused.push(`unit ${id}: duplicate id`); continue; }
    if (units.length >= policy.maxUnits) { refused.push(`unit ${id}: over max_units ${policy.maxUnits}`); continue; }
    const checks = (Array.isArray(o.checks) ? o.checks : []).map((c, k) => parseCheck(c, k));
    if (checks.some(c => !c || (c.kind === 'file' && (c.path.startsWith('/') || c.path.split('/').includes('..'))))) { refused.push(`unit ${id}: a check is not a safe copilot check`); continue; }
    const asked = Array.isArray(o.doneWhen) ? o.doneWhen.filter((x): x is string => typeof x === 'string' && /^probe:[a-z][a-z0-9-]*$/u.test(x)) : [];
    const doneWhen = asked.length ? asked : [...(policy.defaultDoneWhen[deliverableOf(role)] ?? [])];
    if (o.files !== undefined && (!Array.isArray(o.files) || o.files.some(f => typeof f !== 'string' || !f.trim()))) { refused.push(`unit ${id}: files must be explicit paths`); continue; }
    ids.add(id);
    units.push({ id, role, ...(o.files ? { files: o.files as string[] } : {}), title: typeof o.title === 'string' ? o.title.slice(0, 120) : id, goal, ...(doneWhen.length ? { doneWhen } : {}), ...(checks.length ? { checks: checks as CopilotCheck[] } : {}) });
  }
  if (!units.length && !refused.length) refused.push('no units in the answer');
  const shown = new Map(context.map(c => [c.file, new Set(c.lines.map((_, i) => c.lineNumbers?.[i] ?? i + 1))]));
  const cites: string[] = []; const refusedCites: string[] = [];
  for (const c of Array.isArray(j.cites) ? j.cites : []) {
    if (typeof c !== 'string') continue;
    const mm = /^(.+?):(\d+)$/u.exec(c.trim());
    const n = mm ? shown.get(normalize(mm[1]!)) : undefined;
    if (mm && n !== undefined && n.has(Number(mm[2]))) cites.push(`${normalize(mm[1]!)}:${mm[2]}`); else refusedCites.push(c);
  }
  return { units, cites, refusedCites, refused, why: typeof j.why === 'string' ? j.why.slice(0, 300) : '' };
}

/** The cited lines' own text (for the record — what the captain read, verbatim). */
export function citedLines(cites: readonly string[], context: readonly ContextFile[]): { cite: string; text: string }[] {
  const byFile = new Map(context.map(c => [c.file, new Map(c.lines.map((line, i) => [c.lineNumbers?.[i] ?? i + 1, line]))]));
  return cites.map(c => { const [f, n] = [c.slice(0, c.lastIndexOf(':')), Number(c.slice(c.lastIndexOf(':') + 1))]; return { cite: c, text: (byFile.get(f)?.get(n) ?? '').slice(0, 200) }; });
}
