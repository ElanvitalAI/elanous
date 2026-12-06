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
  readonly context: { readonly index: string; readonly filesMax: number; readonly headBytes: number };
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
    context: { index: String(dc.context?.index ?? 'CONTEXT-INDEX.md'), filesMax: pos(dc.context?.files_max, 'context.files_max'), headBytes: pos(dc.context?.head_bytes, 'context.head_bytes') },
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

export interface ContextFile { readonly file: string; readonly lines: readonly string[] }

/** The project folder the captain may read: the index and the files it links (relative · inside the folder), heads only. */
export function projectContext(folder: string, policy: CaptainPolicy): ContextFile[] {
  const out: ContextFile[] = [];
  const index = join(folder, policy.context.index);
  if (!existsSync(index)) return out;
  const head = (p: string): string[] => readFileSync(p, 'utf8').slice(0, policy.context.headBytes).split('\n');
  out.push({ file: policy.context.index, lines: head(index) });
  const text = readFileSync(index, 'utf8');
  const seen = new Set<string>();
  for (const m of text.matchAll(/`(context\/[^`\s*]+?\.(?:md|json|yaml|csv|txt))`/gu)) {
    const rel = normalize(m[1]!);
    if (rel.startsWith('..') || seen.has(rel)) continue;
    const p = join(folder, rel);
    if (!existsSync(p) || !statSync(p).isFile()) continue;
    seen.add(rel);
    out.push({ file: rel, lines: head(p) });
    if (out.length > policy.context.filesMax) break;
  }
  return out;
}

export function decomposePrompt(mission: string, spec: OrganSpec, context: readonly ContextFile[], policy: CaptainPolicy): { system: string; user: string } {
  const roles = spec.members.filter(m => m.kind === 'task').map(m => `- ${m.role}: ${m.duty ?? ''}${m.template ? ` (template ${m.template})` : ''}`);
  const ctx = context.map(c => `=== ${c.file}\n${c.lines.map((l, i) => `${i + 1}| ${l}`).join('\n')}`).join('\n\n');
  return {
    system: [
      `You are the captain Elan of the organ «${spec.id}». Split the mission into at most ${policy.maxUnits} independent units, one per part a department Elan can finish alone.`,
      'Read ONLY the project files shown. Cite what you used as "file:line" exactly as numbered. Do not invent facts the files do not state.',
      'Answer with ONE JSON object and nothing else:',
      '{"units":[{"id":"kebab-id","role":"<one of the roles>","title":"short name","goal":"what this Elan must produce, with the facts it needs","doneWhen":["probe:…"]?,"checks":[{"id":"…","kind":"file","path":"relative/path","contains":"…"}]?}],"cites":["file:line", …],"why":"one line"}',
    ].join('\n'),
    user: `Mission: ${mission}\n\nRoles (role: duty):\n${roles.join('\n')}\n\nProject files:\n${ctx || '(none)'}`,
  };
}

export interface DecomposedUnit { readonly id: string; readonly role: string; readonly title: string; readonly goal: string; readonly doneWhen?: readonly string[]; readonly checks?: readonly CopilotCheck[] }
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
    ids.add(id);
    units.push({ id, role, title: typeof o.title === 'string' ? o.title.slice(0, 120) : id, goal, ...(doneWhen.length ? { doneWhen } : {}), ...(checks.length ? { checks: checks as CopilotCheck[] } : {}) });
  }
  if (!units.length && !refused.length) refused.push('no units in the answer');
  const shown = new Map(context.map(c => [c.file, c.lines.length]));
  const cites: string[] = []; const refusedCites: string[] = [];
  for (const c of Array.isArray(j.cites) ? j.cites : []) {
    if (typeof c !== 'string') continue;
    const mm = /^(.+?):(\d+)$/u.exec(c.trim());
    const n = mm ? shown.get(normalize(mm[1]!)) : undefined;
    if (mm && n !== undefined && Number(mm[2]) >= 1 && Number(mm[2]) <= n) cites.push(`${normalize(mm[1]!)}:${mm[2]}`); else refusedCites.push(c);
  }
  return { units, cites, refusedCites, refused, why: typeof j.why === 'string' ? j.why.slice(0, 300) : '' };
}

/** The cited lines' own text (for the record — what the captain read, verbatim). */
export function citedLines(cites: readonly string[], context: readonly ContextFile[]): { cite: string; text: string }[] {
  const byFile = new Map(context.map(c => [c.file, c.lines]));
  return cites.map(c => { const [f, n] = [c.slice(0, c.lastIndexOf(':')), Number(c.slice(c.lastIndexOf(':') + 1))]; return { cite: c, text: (byFile.get(f)?.[n - 1] ?? '').slice(0, 200) }; });
}
