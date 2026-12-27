/**
 * NEXUS-PORT-LITERAL-LINT — forbidden-literal guard on NEW code (not a ratcheting cap).
 *
 * Rejects PRs that introduce new literals for a retired Nexus port (graphs/policies/nexus-ports.yaml
 * `production.retired`, e.g. 31416) in `src/`, `scripts/`, or `*.plist*` files.
 * Existing literals are left for NEXUS-PORT-PLIST-FROM-POLICY to remove.
 * Exempt: comments, tests (`*.test.*`, `*.spec.*`, `*.test-fixture.*`), fixtures/, and sim-world data.
 *
 *   bun scripts/ratchets/nexus-port-literals-new.ts
 *   bun scripts/ratchets/nexus-port-literals-new.ts --base <ref>
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadNexusPortPolicy, nexusPortPolicyPath } from '../../src/nexus/universe-ports.js';
import { isCommentLine, SIM_WORLD_DIRS } from './resource-facts-literals.js';

export const ROOT = join(import.meta.dir, '..', '..');
export const SCOPES = ['src/', 'scripts/'] as const;
const GIT_PATHSPECS = ['src/', 'scripts/', '*.plist', '*.plist.*'] as const;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export function retiredNexusPorts(cwd = ROOT): number[] {
  const localPolicy = nexusPortPolicyPath(cwd);
  const policyFile = existsSync(localPolicy) ? localPolicy : nexusPortPolicyPath(ROOT);
  return loadNexusPortPolicy(policyFile).production.retired;
}

export function retiredPortPattern(ports: readonly number[] = retiredNexusPorts()): RegExp | null {
  const uniq = [...new Set(ports)].filter((p) => Number.isInteger(p) && p > 0);
  if (!uniq.length) return null;
  return new RegExp(`(?<!\\d)(?:${uniq.map((p) => esc(String(p))).join('|')})(?!\\d)`, 'u');
}

export function inScope(rel: string): boolean {
  return SCOPES.some((s) => rel.startsWith(s)) || /\.plist(?:\.[^/]+)?$/iu.test(rel);
}

export function exempt(rel: string): boolean {
  if (!inScope(rel)) return true;
  if (/\.(?:test|spec|test-fixture)\.[cm]?[jt]sx?$/iu.test(rel)) return true;
  if (/(^|\/)(?:fixtures|__fixtures__|testdata)\//iu.test(rel)) return true;
  if (SIM_WORLD_DIRS.some((d) => rel.startsWith(d))) return true;
  return false;
}

function isNexusPortCommentLine(line: string): boolean {
  if (isCommentLine(line)) return true;
  return line.trim().startsWith('<!--');
}

function stripInlineComments(line: string): string {
  return line
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/\s\/\/.*$/u, '')
    .replace(/\s+#\s.*$/u, '');
}

export interface Offender {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** Pure: added lines of a `git diff --unified=0` that spell a retired Nexus port outside exempt files. */
export function newNexusPortLiterals(diff: string, pattern: RegExp | null = retiredPortPattern()): Offender[] {
  if (!pattern) return [];
  const out: Offender[] = [];
  let file: string | null = null;
  let line = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//u, '');
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(raw);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (!file || raw.startsWith('---')) continue;
    if (raw.startsWith('+')) {
      const text = raw.slice(1);
      if (!exempt(file) && !isNexusPortCommentLine(text)) {
        const code = stripInlineComments(text);
        if (pattern.test(code)) out.push({ file, line, text: text.trim().slice(0, 160) });
      }
      line++;
    } else if (!raw.startsWith('-') && !raw.startsWith('\\')) {
      line++;
    }
  }
  return out;
}

function collectUntrackedDiff(cwd: string, git: (...a: string[]) => string): string {
  let raw = '';
  try {
    raw = git('ls-files', '--others', '--exclude-standard', '--', ...GIT_PATHSPECS);
  } catch {
    return '';
  }
  const chunks: string[] = [];
  for (const rel of raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const normalized = rel.replace(/\\/g, '/');
    if (exempt(normalized)) continue;
    try {
      const body = readFileSync(join(cwd, rel), 'utf8');
      const lines = body.split(/\r?\n/);
      chunks.push(`+++ b/${normalized}`);
      chunks.push(`@@ -0,0 +1,${lines.length} @@`);
      for (const l of lines) chunks.push(`+${l}`);
    } catch { /* ignore unreadable untracked entry */ }
  }
  return chunks.join('\n');
}

export function runNexusPortLiteralsGate(opts: { cwd?: string; base?: string; log?: (m: string) => void } = {}): number {
  const cwd = opts.cwd ?? ROOT;
  const log = opts.log ?? ((m: string) => console.log(m));
  const git = (...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  let base: string;
  const ref = opts.base ?? process.env.RATCHET_BASE_REF ?? process.env.ELANOUS_GATE_BASE_SHA ?? 'origin/main';
  try {
    const main = git('rev-parse', '--verify', '--end-of-options', `${ref === 'origin/main' ? 'refs/remotes/origin/main' : ref}^{commit}`).trim();
    base = git('merge-base', main, 'HEAD').trim();
  } catch {
    log('nexus-port-literals-new: no merge-base reachable — nothing to judge (pass)');
    return 0;
  }
  const trackedDiff = git('diff', '--unified=0', '--no-color', '--no-ext-diff', base, '--', ...GIT_PATHSPECS);
  const untrackedDiff = collectUntrackedDiff(cwd, git);
  const diff = untrackedDiff ? `${trackedDiff}\n${untrackedDiff}` : trackedDiff;
  const bad = newNexusPortLiterals(diff, retiredPortPattern(retiredNexusPorts(cwd)));
  if (!bad.length) {
    log(`nexus-port-literals-new: ok (no new retired nexus port literal since ${base.slice(0, 10)})`);
    return 0;
  }
  log(`nexus-port-literals-new: ${bad.length} new retired nexus port literal(s) — read production.nexus from graphs/policies/nexus-ports.yaml instead:`);
  for (const b of bad) log(`  ${b.file}:${b.line}  ${b.text}`);
  return 1;
}

if (import.meta.main) {
  const i = process.argv.indexOf('--base');
  process.exit(runNexusPortLiteralsGate(i > 0 ? { base: process.argv[i + 1]! } : {}));
}
