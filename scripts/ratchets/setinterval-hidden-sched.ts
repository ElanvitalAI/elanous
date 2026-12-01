/**
 * SETINTERVAL-HIDDEN-SCHED-RATCHET (0.4.3 · RFC-ONE-RUNTIME §10 · BOARD-TRIAGE-1129 §11) —
 * Resident `setInterval` timers in `src/` are hidden schedules outside the trigger registry.
 *
 * S: `src/` accumulates resident `setInterval(...)` loops that run invisibly alongside launchd/cron/trigger-registry.
 * C: Nothing refused a new hidden `setInterval` timer when a PR added one without registering it.
 * A: Inventory every non-test `src/**\/*.ts(x)` `setInterval(...)` call (via TypeScript AST, zero comment/string false positives)
 *    in ONE canonical registry YAML (`graphs/policies/setinterval-registry.yaml`).
 *    Any new unregistered `setInterval` file or count growth over the registered row fails pregate RED (`test/rules-contract.test.ts`
 *    and `scripts/ratchets/setinterval-hidden-sched.test.ts`). Burn-down (`--update`) only ever lowers counts.
 *
 *   bun run scripts/ratchets/setinterval-hidden-sched.ts              # check (exit 1 on unregistered/grown setInterval)
 *   bun run scripts/ratchets/setinterval-hidden-sched.ts --inventory  # print Markdown inventory table
 *   bun run scripts/ratchets/setinterval-hidden-sched.ts --update     # burn-down: shrink registry counts (never grows)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { parse, stringify } from 'yaml';

export const ROOT = join(import.meta.dir, '..', '..');
export const REGISTRY_PATH = join(ROOT, 'graphs', 'policies', 'setinterval-registry.yaml');
export const GUIDANCE =
  '숨은 상주 setInterval 타이머 신설 금지 — 트리거 원장(graphs/triggers)으로 이관하거나 graphs/policies/setinterval-registry.yaml 에 등록 행을 추가 (RFC-ONE-RUNTIME)';

const SOURCE_FILE = /\.tsx?$/;
const SKIP_SOURCE = /(?:\.test\.tsx?|\.d\.ts)$/;
const SKIP_DIRS = new Set(['node_modules', 'fixtures', '__fixtures__']);

export interface SetIntervalSite {
  readonly file: string;
  readonly count: number;
  readonly lines: readonly number[];
}

export interface SetIntervalRegistryEntry {
  readonly file: string;
  readonly count: number;
  readonly status: 'frozen-legacy' | 'registered';
  readonly reason: string;
}

export interface SetIntervalRegistry {
  readonly version: 1;
  readonly entries: readonly SetIntervalRegistryEntry[];
}

function isSetIntervalCallee(expr: ts.LeftHandSideExpression): boolean {
  if (ts.isIdentifier(expr)) return expr.text === 'setInterval';
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text === 'setInterval';
  return false;
}

/** Pure AST scanner: exact 1-based line numbers of every `setInterval(...)` call expression in one TypeScript source. */
export function scanSetIntervalSource(source: string, file: string): number[] {
  if (!/\bsetInterval\b/.test(source)) return [];
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isSetIntervalCallee(node.expression)) {
      const pos = sf.getLineAndCharacterOfPosition(node.expression.getStart(sf));
      lines.push(pos.line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

function walkSources(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSources(full, out);
    else if (entry.isFile() && SOURCE_FILE.test(entry.name) && !SKIP_SOURCE.test(entry.name)) out.push(full);
  }
}

/** Scan all non-test `src/**\/*.ts(x)` files and return sorted per-file `setInterval` call sites. */
export function scanSetIntervalSites(root = ROOT): Record<string, SetIntervalSite> {
  const files: string[] = [];
  walkSources(join(root, 'src'), files);
  const out: Record<string, SetIntervalSite> = {};
  for (const abs of files.sort()) {
    const rel = relative(root, abs).split('\\').join('/');
    const lines = scanSetIntervalSource(readFileSync(abs, 'utf8'), rel);
    if (lines.length > 0) out[rel] = { file: rel, count: lines.length, lines };
  }
  return out;
}

/** Parse and validate `graphs/policies/setinterval-registry.yaml` fail-closed. */
export function parseSetIntervalRegistry(text: string): SetIntervalRegistry {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1) {
    throw new Error('setinterval-registry: version must be 1');
  }
  if (!Array.isArray(raw.entries)) {
    throw new Error('setinterval-registry: entries must be a list');
  }
  const seen = new Set<string>();
  const entries: SetIntervalRegistryEntry[] = [];
  for (const [index, item] of raw.entries.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`setinterval-registry: entries[${index}] must be an object`);
    }
    const row = item as Record<string, unknown>;
    const file = typeof row.file === 'string' ? row.file.trim() : '';
    const count = row.count;
    const status = row.status;
    const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
    if (!file || !file.startsWith('src/') || file.includes('..')) {
      throw new Error(`setinterval-registry: entries[${index}].file must be a src/-relative path`);
    }
    if (seen.has(file)) {
      throw new Error(`setinterval-registry: duplicate file entry ${file}`);
    }
    seen.add(file);
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) {
      throw new Error(`setinterval-registry: entries[${index}].count must be a positive integer`);
    }
    if (status !== 'frozen-legacy' && status !== 'registered') {
      throw new Error(`setinterval-registry: entries[${index}].status must be frozen-legacy or registered`);
    }
    if (!reason) {
      throw new Error(`setinterval-registry: entries[${index}].reason must be non-empty`);
    }
    entries.push({ file, count, status, reason });
  }
  return { version: 1, entries };
}

export function readSetIntervalRegistry(path = REGISTRY_PATH): SetIntervalRegistry {
  return parseSetIntervalRegistry(readFileSync(path, 'utf8'));
}

/** Pure violation list: any file with `setInterval` absent from registry, or exceeding its registered count. */
export function setIntervalViolations(
  scanned: Readonly<Record<string, SetIntervalSite>>,
  registry: SetIntervalRegistry,
): string[] {
  const allowed = new Map(registry.entries.map((e) => [e.file, e]));
  const violations: string[] = [];
  for (const [file, site] of Object.entries(scanned).sort(([a], [b]) => a.localeCompare(b))) {
    const entry = allowed.get(file);
    if (!entry) {
      violations.push(`unregistered: ${file} (${site.count} call(s) at line ${site.lines.join(',')})`);
      continue;
    }
    if (site.count > entry.count) {
      violations.push(`grown: ${file} (${site.count} > ${entry.count} at line ${site.lines.join(',')})`);
    }
  }
  return violations;
}

/** Burn-down helper: lowers counts to min(current, registered) and drops files that reached 0. Never grows. */
export function shrinkRegistry(
  scanned: Readonly<Record<string, SetIntervalSite>>,
  registry: SetIntervalRegistry,
): SetIntervalRegistry {
  const next: SetIntervalRegistryEntry[] = [];
  for (const entry of registry.entries) {
    const current = scanned[entry.file]?.count ?? 0;
    const count = Math.min(entry.count, current);
    if (count > 0) next.push({ ...entry, count });
  }
  return { version: 1, entries: next };
}

export function totalSetIntervalCalls(scanned: Readonly<Record<string, SetIntervalSite>>): number {
  return Object.values(scanned).reduce((acc, site) => acc + site.count, 0);
}

/** Render a Markdown inventory table of every resident `setInterval` timer in `src/`. */
export function formatInventoryMarkdown(
  scanned: Readonly<Record<string, SetIntervalSite>>,
  registry: SetIntervalRegistry,
): string {
  const byFile = new Map(registry.entries.map((e) => [e.file, e]));
  const rows = Object.values(scanned).sort((a, b) => a.file.localeCompare(b.file));
  const lines = [
    `# src/ Resident setInterval Inventory (${rows.length} files · ${totalSetIntervalCalls(scanned)} calls)`,
    '',
    '| File | Calls | Lines | Registry Status | Reason |',
    '|---|---:|---|---|---|',
  ];
  for (const site of rows) {
    const reg = byFile.get(site.file);
    const status = !reg ? 'UNREGISTERED' : site.count > reg.count ? `GROWN (${site.count}>${reg.count})` : reg.status;
    lines.push(`| \`${site.file}\` | ${site.count} | ${site.lines.join(', ')} | ${status} | ${reg?.reason ?? '-'} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function serializeSetIntervalRegistry(registry: SetIntervalRegistry): string {
  const header = [
    '# SETINTERVAL-HIDDEN-SCHED-RATCHET (0.4.3 · RFC-ONE-RUNTIME §10) — canonical inventory & registry of resident setInterval timers in src/.',
    '# Reader: scripts/ratchets/setinterval-hidden-sched.ts (enforced in pregate via test/rules-contract.test.ts).',
    '# New resident setInterval timers without a registry row fail pregate RED. Burn down via `bun run scripts/ratchets/setinterval-hidden-sched.ts --update`.',
  ].join('\n');
  const body = stringify({
    version: registry.version,
    entries: registry.entries.map((e) => ({ file: e.file, count: e.count, status: e.status, reason: e.reason })),
  });
  return `${header}\n${body}`;
}

if (import.meta.main) {
  const scanned = scanSetIntervalSites();
  if (process.argv.includes('--init')) {
    const entries: SetIntervalRegistryEntry[] = Object.values(scanned)
      .sort((a, b) => a.file.localeCompare(b.file))
      .map((site) => ({
        file: site.file,
        count: site.count,
        status: 'frozen-legacy',
        reason: `existing resident setInterval inventory (lines ${site.lines.join(',')}) — migrate to trigger registry or register`,
      }));
    writeFileSync(REGISTRY_PATH, serializeSetIntervalRegistry({ version: 1, entries }));
    console.log(`setinterval-registry initialized: ${entries.length} files · ${totalSetIntervalCalls(scanned)} calls`);
    process.exit(0);
  }
  const registry = readSetIntervalRegistry();
  if (process.argv.includes('--inventory')) {
    process.stdout.write(formatInventoryMarkdown(scanned, registry));
    process.exit(0);
  }
  if (process.argv.includes('--update')) {
    const next = shrinkRegistry(scanned, registry);
    writeFileSync(REGISTRY_PATH, serializeSetIntervalRegistry(next));
    console.log(`setinterval-registry updated: ${next.entries.length} files · ${next.entries.reduce((n, e) => n + e.count, 0)} calls`);
    process.exit(0);
  }
  const violations = setIntervalViolations(scanned, registry);
  if (violations.length > 0) {
    console.error(`SETINTERVAL-HIDDEN-SCHED-RATCHET RED (${violations.length}):\n  ${violations.join('\n  ')}\n→ ${GUIDANCE}`);
    process.exit(1);
  }
  console.log(`SETINTERVAL-HIDDEN-SCHED-RATCHET pass: ${Object.keys(scanned).length} files · ${totalSetIntervalCalls(scanned)} calls (0 unregistered)`);
}
