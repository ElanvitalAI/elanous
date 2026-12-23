/**
 * HOSTS-FROM-REGISTRY-TAGS guard (0.4.6 P0 · 대표 12-05 15:43 «이런 형태로 남아 있는 스크립트·그래프는 모두 문제가 된다»).
 *
 * A structural check on NEW code, not a counting ceiling: a line this change ADDS under src/ or graphs/ that spells a host name
 * fails — unless the file is the registry seed (src/kit/resource-facts/defaults.ts · graphs/policies/host-registry.yaml), a test
 * (*.test.ts · fixtures/) or simulated-world scenario data (src/ux-sim/sim-world · worlds). Comment lines are history, not routing,
 * and pass. A consumer names a tag instead: `hostsByTag('role:<topic>')` (src/kit/resource-facts) · `eln world host ls --tag …`.
 *
 * Host vocabulary = every host name the registry knows (the seed ∪ the live world ledger when readable) ∪ name SHAPES (cloud
 * numbering · spot names · tailnet FQDNs) — no machine name is written in this file (HOST-NAME-LITERALS-TO-LEDGER · 대표 12-18 20:1x),
 * so a host registered in the ledger is guarded from then on with no edit here.
 *
 *   bun scripts/ratchets/host-literals-new.ts                 # diff = merge-base(RATCHET_BASE_REF | ELANOUS_GATE_BASE_SHA | origin/main, HEAD) .. worktree
 *   bun scripts/ratchets/host-literals-new.ts --base <ref>
 * No base reachable (shallow tarball) → says so and passes: the check needs a diff to judge.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { DEFAULT_HOSTS } from '../../src/kit/resource-facts/defaults.js';
import { isCommentLine, SIM_WORLD_DIRS } from './resource-facts-literals.js';

export const ROOT = join(import.meta.dir, '..', '..');
export const SEED_FILES: ReadonlySet<string> = new Set(['src/kit/resource-facts/defaults.ts', 'graphs/policies/host-registry.yaml', 'graphs/policies/host-device-protect.yaml', 'graphs/policies/seat-assign.yaml']);
export const SCOPES = ['src/', 'graphs/', 'scripts/'] as const;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** Name SHAPES (not names): cloud hosts minted by number · spot hosts minted per day · any tailnet machine FQDN. A machine name is
 *  never listed here (HOST-NAME-LITERALS-TO-LEDGER · 대표 12-18 20:1x) — names come from the registry below. */
export const HOST_SHAPES: readonly string[] = [String.raw`gcp\d+`, String.raw`aws\d+`, String.raw`spot-(?:aws|gcp)-\d{8}-[a-z0-9]{4}`, String.raw`[a-z0-9-]+\.tail[0-9a-f]+\.ts\.net`];
/** A registered name shorter than this is not judged as a literal (too likely to collide with an ordinary token). */
const MIN_NAME = 3; // not-policy: a lexical floor for the matcher, not an operating value
/** Every host name the registry knows: the seed (src/kit/resource-facts/defaults.ts) ∪ the live world ledger rows when this host can
 *  read them (resource facts · HQ and the land preflight) — the vocabulary grows with the ledger, never with an edit here. */
export function registeredHostNames(): string[] {
  const out = new Set(DEFAULT_HOSTS.map(h => h.host));
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../../src/kit/resource-facts/facts.js') as typeof import('../../src/kit/resource-facts/facts.js');
    for (const h of rf.resourceFacts({ fresh: true }).hosts) out.add(h.host);
  } catch { /* no ledger here: the seed answers */ }
  return [...out].map(n => n.slice(n.lastIndexOf('@') + 1).toLowerCase()).filter(n => n.length >= MIN_NAME && /^[a-z0-9][a-z0-9-]*$/u.test(n));
}
export function hostPattern(names: readonly string[] = registeredHostNames()): RegExp {
  const alts = [...HOST_SHAPES, ...[...new Set(names)].map(esc)].join('|');
  return new RegExp(`\\b(?:${alts})\\b`, 'u');
}

export function exempt(rel: string): boolean {
  if (!SCOPES.some(s => rel.startsWith(s))) return true;
  if (SEED_FILES.has(rel)) return true;
  if (/\.test\.tsx?$/u.test(rel) || /(^|\/)(fixtures|__fixtures__|testdata)\//u.test(rel)) return true;
  if (SIM_WORLD_DIRS.some(d => rel.startsWith(d))) return true;
  return false;
}

export interface Offender { readonly file: string; readonly line: number; readonly text: string }

/** Pure: added lines of a `git diff --unified=0` that spell a host outside the exempt files. */
export function newHostLiterals(diff: string, pattern: RegExp = hostPattern()): Offender[] {
  const out: Offender[] = [];
  let file: string | null = null; let line = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) { const p = raw.slice(4).trim(); file = p === '/dev/null' ? null : p.replace(/^b\//u, ''); continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(raw);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (!file || raw.startsWith('---')) continue;
    if (raw.startsWith('+')) {
      const text = raw.slice(1);
      if (!exempt(file) && !isCommentLine(text) && pattern.test(text.replace(/\s\/\/\s.*$/u, ''))) out.push({ file, line, text: text.trim().slice(0, 160) });
      line++;
    } else if (!raw.startsWith('-') && !raw.startsWith('\\')) line++;
  }
  return out;
}

export function runHostLiteralsGate(opts: { cwd?: string; base?: string; log?: (m: string) => void } = {}): number {
  const cwd = opts.cwd ?? ROOT; const log = opts.log ?? ((m: string) => console.log(m));
  const git = (...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  let base: string;
  const ref = opts.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
  try {
    const main = git('rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`).trim();
    base = git('merge-base', main, 'HEAD').trim();
  }
  catch { log('host-literals-new: no merge-base reachable — nothing to judge (pass)'); return 0; }
  const diff = git('diff', '--unified=0', '--no-color', '--no-ext-diff', base, '--', ...SCOPES);
  const bad = newHostLiterals(diff);
  if (!bad.length) { log(`host-literals-new: ok (no new host literal since ${base.slice(0, 10)})`); return 0; }
  log(`host-literals-new: ${bad.length} new host literal(s) — name a registry tag instead (hostsByTag · graphs/policies/host-registry.yaml topics):`);
  for (const b of bad) log(`  ${b.file}:${b.line}  ${b.text}`);
  return 1;
}

if (import.meta.main) {
  const i = process.argv.indexOf('--base');
  process.exit(runHostLiteralsGate(i > 0 ? { base: process.argv[i + 1]! } : {}));
}
