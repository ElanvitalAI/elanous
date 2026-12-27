/**
 * OPS-VALUES-YAML-ONLY (OPS-VALUES-LEDGER-DOORS · 대표 12-18 19:2x «운영 DB 로 조정 가능한 것은 PR 이 생기지 않게»).
 *
 * A structural check on THIS change, not a ceiling: a registered operating value (graphs/policies/ops-values.yaml keys) whose YAML
 * default this change moves fails — the value moves with `eln ops-value set <key> <value> --by <seat> --why "…"` (one audited ledger
 * row · no PR). A structural PR that must move the default itself (a new meaning · a new baseline every host starts from) says so
 * with a line `ops-default-change: <why>` in a commit message of the change (or ELANOUS_PR_BODY when the caller passes the PR body).
 * Money and paid-int changes cannot use this exception, including adding or removing their defaults. Not judged: ordinary keys added or removed (structure) · the registry itself (rules and ranges are reviewed YAML) · unregistered keys.
 *
 *   bun scripts/ratchets/ops-values-yaml-only.ts [--base <ref>]   # base = merge-base(RATCHET_BASE_REF | ELANOUS_GATE_BASE_SHA | origin/main, HEAD)
 * No base reachable (shallow tarball) → says so and passes.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getPath, requiresMoneyApproval, ruleFor, splitKey, type OpsRegistry } from '../../src/kit/ops-values/index.js';
import { combineOpsRegistry, readOpsRegistry } from '../../src/kit/ops-values/registry.js';

export const ROOT = join(import.meta.dir, '..', '..');
export const REGISTRY = 'graphs/policies/ops-values.yaml';
export const ESCAPE = /^\s*ops-default-change:\s*\S.{3,}/mu;

export interface Moved { readonly key: string; readonly from: unknown; readonly to: unknown }

/** Pure: every concrete registered key (wildcards expanded over both documents) whose value differs between base and head. */
export function movedDefaults(reg: OpsRegistry, file: string, base: unknown, head: unknown): Moved[] {
  const out: Moved[] = [];
  const expand = (path: readonly string[], i: number, acc: string[]): string[][] => {
    if (i === path.length) return [acc];
    if (path[i] !== '*') return expand(path, i + 1, [...acc, path[i]!]);
    const keys = new Set<string>();
    for (const d of [base, head]) { const v = getPath(d, acc); if (v && typeof v === 'object' && !Array.isArray(v)) for (const k of Object.keys(v)) keys.add(k); }
    return [...keys].flatMap(k => expand(path, i + 1, [...acc, k]));
  };
  const seen = new Set<string>();
  for (const rule of reg.keys.filter(k => k.file === file)) {
    for (const p of expand(rule.path, 0, [])) {
      const key = `${file}#${p.join('.')}`;
      if (seen.has(key)) continue; seen.add(key);
      const a = getPath(base, p); const b = getPath(head, p);
      // Adding or removing a protected default also moves money into or out of YAML.
      // Ordinary keys retain the structural-change exception.
      if ((a === undefined || b === undefined) && !requiresMoneyApproval(rule)) continue;
      if (a === undefined && b === undefined) continue;
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ key, from: a, to: b });
    }
  }
  return out;
}

export function runOpsValuesGate(opts: { cwd?: string; base?: string; log?: (m: string) => void; prBody?: string } = {}): number {
  const cwd = opts.cwd ?? ROOT; const log = opts.log ?? ((m: string) => console.log(m));
  const git = (...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  let base: string;
  const ref = opts.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
  try {
    const main = git('rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`).trim();
    base = git('merge-base', main, 'HEAD').trim();
  } catch { log('ops-values-yaml-only: no merge-base reachable — nothing to judge (pass)'); return 0; }
  const pieceDir = 'graphs/policies/ops-values/';
  let reg: OpsRegistry;
  let previousRegistry: OpsRegistry | undefined;
  try { reg = readOpsRegistry(join(cwd, REGISTRY)); } catch (e) { log(`ops-values-yaml-only: ${REGISTRY} unreadable (${String(e).slice(0, 120)}) — fail`); return 1; }
  // Removing a registration in the same PR must not hide a moved default.
  if (git('ls-tree', '--name-only', base, '--', REGISTRY).trim()) {
    try {
      const pieceFiles = git('ls-tree', '-r', '--name-only', base, '--', pieceDir).split('\n').filter(f => f.endsWith('.yaml'));
      const previous = combineOpsRegistry(git('show', `${base}:${REGISTRY}`), REGISTRY, pieceFiles.map(f => ({ name: f.slice(pieceDir.length), text: git('show', `${base}:${f}`) })));
      previousRegistry = previous;
      if (git('ls-tree', '-r', '--name-only', base, '--', pieceDir).trim()) {
        const newDoc = parse(readFileSync(join(cwd, REGISTRY), 'utf8')) as { keys?: Record<string, unknown>; deferred?: Record<string, unknown> };
        const oldKeys = new Set(previous.keys.map(rule => rule.pattern));
        const oldDeferred = new Set(Object.keys(previous.deferred));
        for (const [section, allowed] of [[newDoc.keys, oldKeys], [newDoc.deferred, oldDeferred]] as const) {
          for (const key of Object.keys(section ?? {})) if (!allowed.has(key)) {
            log(`ops-values-yaml-only: new key ${key} belongs in ${pieceDir}${splitKey(key)?.file ?? '<policy>.yaml'}`); return 1;
          }
        }
      }
      const patterns = new Set(reg.keys.map(k => k.pattern));
      reg = { ...reg, keys: [...reg.keys, ...previous.keys.filter(k => !patterns.has(k.pattern))] };
    } catch (e) {
      log(`ops-values-yaml-only: cannot read base registry (${String(e).slice(0, 120)})`);
      return 1;
    }
  }
  const files = [...new Set(reg.keys.map(k => k.file))];
  const changed = new Set(git('diff', '--name-only', base, '--', ...files.map(f => `graphs/policies/${f}`)).split('\n').filter(Boolean));
  const moved: Moved[] = [];
  for (const f of files) {
    const rel = `graphs/policies/${f}`;
    if (!changed.has(rel)) continue;
    let a: unknown; let b: unknown;
    try { a = parse(git('show', `${base}:${rel}`)); } catch { continue; }      // new file = structure
    try { b = parse(readFileSync(join(cwd, rel), 'utf8')); } catch { continue; } // removed = structure
    const changes = [...movedDefaults(reg, f, a, b), ...(previousRegistry ? movedDefaults(previousRegistry, f, a, b) : [])];
    for (const change of changes) if (!moved.some(existing => existing.key === change.key)) moved.push(change);
  }
  if (!moved.length) { log(`ops-values-yaml-only: ok (no registered operating value moved since ${base.slice(0, 10)})`); return 0; }
  const body = opts.prBody ?? process.env.ELANOUS_PR_BODY ?? '';
  let msgs = '';
  try { msgs = git('log', '--format=%B', `${base}..HEAD`); } catch { /* none */ }
  const moneyMoved = moved.some(m => [ruleFor(reg, m.key), previousRegistry && ruleFor(previousRegistry, m.key)].some(rule => rule && requiresMoneyApproval(rule)));
  if (!moneyMoved && (ESCAPE.test(body) || ESCAPE.test(msgs))) { log(`ops-values-yaml-only: ${moved.length} default(s) moved with an ops-default-change line — pass (${moved.map(m => m.key).join(' · ')})`); return 0; }
  log(`ops-values-yaml-only: ${moved.length} registered operating value(s) moved in YAML — adjust with \`eln ops-value set <key> <value> --by <seat> --why "…"\` (no PR):`);
  for (const m of moved) log(`  ${m.key}: ${JSON.stringify(m.from)} → ${JSON.stringify(m.to)}   →  eln ops-value set ${m.key} '${JSON.stringify(m.to)}' --by <seat> --why "…"`);
  log('  non-money structural default changes can carry `ops-default-change: <why>` in a commit message / the PR body; money changes cannot.');
  return 1;
}

if (import.meta.main) {
  const i = process.argv.indexOf('--base');
  process.exit(runOpsValuesGate(i > 0 ? { base: process.argv[i + 1]! } : {}));
}
