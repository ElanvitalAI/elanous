/**
 * NO-SHADOW-STAGE ratchet (CEO 11-29 21:0x «쉐도우는 하지 마세요. 충분한 시뮬월드 테스트 통하고 바로 실전으로» ·
 * 14:0x «그림자 모드 웬만해서는 만들지 마세요. 켜는 것을 까먹게 되고, 실전으로 체크하는 게 낫습니다»).
 *
 * S: units shipped a built-in shadow stage («SHADOW: routes nothing · live after ≥ 90 % agreement») and stayed there for
 *    days — the steward-mail graph recorded «would have woken» while OP drowned in 209 mails/h.
 * C: a shadow stage is a switch nobody remembers to flip; the proof is the sim world (edge scenes on the real path).
 * A: this ratchet refuses a NEW built-in shadow stage. A finding is allowed only when graphs/policies/no-shadow-stage.yaml
 *    lists its file with a reason and an expiry date that has not passed. An exception whose file no longer has a finding
 *    is reported as stale (delete the row) but does not refuse — a PR that turns a unit live must not be blocked by the
 *    row it made obsolete; the next PR that touches the list deletes it.
 *
 * Findings:
 *   yaml (graphs/** · plugins/** · src/kit/** *.yaml|*.yml)
 *     stage-shadow       a `stage:` or `mode:` key whose value is `shadow` (any depth)
 *     cutover-after      `loop.cutover_after` > 0 (a declared shadow window before a trigger goes live)
 *     agreement-gate     a `flipAgreement` / `flipMinTurns` key (promote-after-agreement gate)
 *     shadow-prose       `loop.title` / `loop.description` names a shadow stage («no shadow …» does not count)
 *   ts (src/** non-test *.ts) and inline code in the yaml files above
 *     default-shadow     a fallback default to 'shadow' (`?? 'shadow'` · `|| 'shadow'`)
 *
 *   bun scripts/ratchets/no-shadow-stage.ts            # check (exit 1 on a refused finding)
 *   bun scripts/ratchets/no-shadow-stage.ts --list     # every finding, allowed or not
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const NO_SHADOW_POLICY = 'graphs/policies/no-shadow-stage.yaml';
export const NO_SHADOW_GUIDANCE =
  '내장 그림자 단계 금지 — 시뮬 월드 엣지 장면으로 증명하고 바로 live (예외 = graphs/policies/no-shadow-stage.yaml 에 이유·만료일)';
const YAML_ROOTS = ['graphs', 'plugins', 'src/kit'] as const;
const TS_ROOT = 'src';
const YAML_FILE = /\.ya?ml$/;
const TS_FILE = /\.tsx?$/;
const NOT_LOGIC = /(?:\.test\.tsx?|\.d\.ts)$/;
const SKIP_DIR = new Set(['node_modules', '.git', 'fixtures', '__fixtures__']);
const DEFAULT_SHADOW = /(?:\?\?|\|\|)\s*['"]shadow['"]/g;
const AGREEMENT_KEYS = new Set(['flipAgreement', 'flipMinTurns']);

export type NoShadowKind = 'stage-shadow' | 'cutover-after' | 'agreement-gate' | 'shadow-prose' | 'default-shadow';
export interface NoShadowFinding { file: string; kind: NoShadowKind; where: string }
export interface NoShadowException { path: string; reason: string; expires: string }
export interface NoShadowResult { ok: boolean; findings: NoShadowFinding[]; refused: string[]; stale: string[] }

function walk(root: string, dir: string, keep: (rel: string) => boolean, out: string[]): void {
  const abs = join(root, dir);
  if (!existsSync(abs)) return;
  for (const name of readdirSync(abs).sort()) {
    if (SKIP_DIR.has(name)) continue;
    const rel = `${dir}/${name}`;
    const st = statSync(join(root, rel));
    if (st.isDirectory()) walk(root, rel, keep, out);
    else if (keep(rel)) out.push(rel);
  }
}

/** «shadow» in prose that is not «no shadow …». */
export function namesShadow(text: string): boolean {
  return /\bshadow\b/i.test(text.replace(/\bno shadow\b/gi, ''));
}

/** YAML findings of one document (pure). An unparsable document is a finding of its own kind-less sort — the caller decides. */
export function scanYamlDoc(doc: unknown, file: string): NoShadowFinding[] {
  const out: NoShadowFinding[] = [];
  const visit = (node: unknown, path: string): void => {
    if (Array.isArray(node)) { node.forEach((v, i) => visit(v, `${path}[${i}]`)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const here = path ? `${path}.${k}` : k;
      if ((k === 'stage' || k === 'mode') && typeof v === 'string' && v.trim().toLowerCase() === 'shadow') out.push({ file, kind: 'stage-shadow', where: `${here}: shadow` });
      if (AGREEMENT_KEYS.has(k)) out.push({ file, kind: 'agreement-gate', where: here });
      visit(v, here);
    }
  };
  visit(doc, '');
  const loop = doc && typeof doc === 'object' ? (doc as { loop?: Record<string, unknown> }).loop : undefined;
  if (loop && typeof loop === 'object') {
    const after = loop.cutover_after;
    if (typeof after === 'number' && after > 0) out.push({ file, kind: 'cutover-after', where: `loop.cutover_after: ${after}` });
    for (const key of ['title', 'description'] as const) {
      const text = loop[key];
      if (typeof text === 'string' && namesShadow(text)) out.push({ file, kind: 'shadow-prose', where: `loop.${key}` });
    }
  }
  return out;
}

/** TS findings of one source (pure): fallback defaults to 'shadow'. */
export function scanTsSource(source: string, file: string): NoShadowFinding[] {
  const out: NoShadowFinding[] = [];
  const lines = source.split('\n');
  lines.forEach((line, i) => {
    if (/^\s*(?:\/\/|\*)/.test(line)) return;
    for (const _ of line.matchAll(DEFAULT_SHADOW)) out.push({ file, kind: 'default-shadow', where: `line ${i + 1}` });
  });
  return out;
}

/** Every finding in the tree at `root`. */
export function scanTree(root: string): NoShadowFinding[] {
  const yamlFiles: string[] = [];
  for (const dir of YAML_ROOTS) walk(root, dir, rel => YAML_FILE.test(rel), yamlFiles);
  const tsFiles: string[] = [];
  walk(root, TS_ROOT, rel => TS_FILE.test(rel) && !NOT_LOGIC.test(rel), tsFiles);
  const out: NoShadowFinding[] = [];
  for (const file of yamlFiles) {
    const text = readFileSync(join(root, file), 'utf8');
    if (!/shadow|cutover_after|flipAgreement|flipMinTurns/i.test(text)) continue;
    let docs: unknown[] = [];
    try { docs = text.split(/^---\s*$/m).map(part => parse(part) as unknown); } catch { continue; } // not this ratchet's job
    for (const doc of docs) out.push(...scanYamlDoc(doc, file));
    out.push(...scanTsSource(text, file)); // inline recipe code (`cmd:`/`run:` bodies) defaults too
  }
  for (const file of tsFiles) {
    const text = readFileSync(join(root, file), 'utf8');
    if (!text.includes('shadow')) continue;
    out.push(...scanTsSource(text, file));
  }
  return out;
}

/** The exception list (graphs/policies/no-shadow-stage.yaml). A malformed row is refused (no silent allow). */
export function readExceptions(root: string): { rows: NoShadowException[]; errors: string[] } {
  const file = join(root, NO_SHADOW_POLICY);
  if (!existsSync(file)) return { rows: [], errors: [] };
  const doc = parse(readFileSync(file, 'utf8')) as { exceptions?: unknown } | null;
  const raw = Array.isArray(doc?.exceptions) ? doc!.exceptions : [];
  const rows: NoShadowException[] = []; const errors: string[] = [];
  raw.forEach((r, i) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const path = typeof row.path === 'string' ? row.path.trim() : '';
    const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
    const expires = typeof row.expires === 'string' ? row.expires.trim() : row.expires instanceof Date ? row.expires.toISOString().slice(0, 10) : '';
    if (!path || !reason || !/^\d{4}-\d{2}-\d{2}$/.test(expires)) { errors.push(`exceptions[${i}] needs path · reason · expires (YYYY-MM-DD)`); return; }
    rows.push({ path, reason, expires });
  });
  return { rows, errors };
}

/** Check the tree: every finding needs a live exception; an exception without a finding is stale (reported only). */
export function checkNoShadow(root: string, now: Date = new Date()): NoShadowResult {
  const findings = scanTree(root);
  const { rows, errors } = readExceptions(root);
  const today = now.toISOString().slice(0, 10);
  const refused = [...errors];
  const byPath = new Map(rows.map(r => [r.path, r]));
  for (const f of findings) {
    const ex = byPath.get(f.file);
    if (!ex) refused.push(`${f.file} · ${f.kind} · ${f.where} — ${NO_SHADOW_GUIDANCE}`);
    else if (ex.expires < today) refused.push(`${f.file} · ${f.kind} · exception expired ${ex.expires} (${ex.reason}) — go live or renew with a reason`);
  }
  const hit = new Set(findings.map(f => f.file));
  const stale = rows.filter(r => !hit.has(r.path)).map(r => `${r.path} · stale exception (no shadow finding left) — delete the row`);
  return { ok: refused.length === 0, findings, refused, stale };
}

if (import.meta.main) {
  const root = process.cwd();
  const r = checkNoShadow(root);
  if (process.argv.includes('--list')) for (const f of r.findings) console.log(`${f.file}\t${f.kind}\t${f.where}`);
  for (const line of r.refused) console.error(`[no-shadow-stage] ✗ ${line}`);
  for (const line of r.stale) console.error(`[no-shadow-stage] ⚠ ${line}`);
  console.log(`[no-shadow-stage] ${r.ok ? 'pass' : 'refused'} findings=${r.findings.length} refused=${r.refused.length}`);
  process.exitCode = r.ok ? 0 : 1;
}
