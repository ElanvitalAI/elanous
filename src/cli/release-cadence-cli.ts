/**
 * `elanous release cadence ops-rules` — YAML-RELEASE-CADENCE-DEF ②: find (and with --apply, replace) the prose
 * release-cadence clock lines in OPS-RULES.md with one pointer to graphs/policies/release-cadence.yaml.
 *
 *   ops-rules [--file <path>] [--json]     dry-run: list each match (line · rule · excerpt) · never writes · exit 0
 *   ops-rules --apply                      atomic rewrite (tmp + rename) · `.bak-cadence-<stamp>` copy next to it ·
 *                                          re-detect after writing · exit 1 when any cadence prose is left
 *
 * The test universe (NODE_ENV=test or a config-dir override) refuses --apply unless the file lives under the OS temp dir.
 */
import type { Command } from 'commander';
import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { defaultSeatStateRoot } from '../knowledge/docs-roots.js';
import { detectOpsRulesProseCadence, replaceOpsRulesProseCadence, type OpsRulesProseMatch } from '../kit/release-cadence/index.js';

/** Excerpt width (characters) for one match in the human listing. */
const excerptChars = 120;

/** Default OPS-RULES path — `<seat-state>/OPS/OPS-RULES.md` (ELANOUS_SEAT_STATE overrides · isolation-aware root otherwise). */
export function defaultOpsRulesPath(): string {
  return join(process.env.ELANOUS_SEAT_STATE ?? defaultSeatStateRoot(), 'OPS', 'OPS-RULES.md');
}

function inTestUniverse(): boolean {
  return process.env.NODE_ENV === 'test' || !!getElanousConfigDirOverride();
}

function realDir(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

/** Whether `file` resolves inside the OS temp dir (symlinks such as /var → /private/var resolved on both sides). */
export function isUnderTempDir(file: string): boolean {
  const tmp = realDir(tmpdir());
  const dir = realDir(dirname(resolve(file)));
  return dir === tmp || dir.startsWith(tmp + sep);
}

export interface OpsRulesCadenceResult {
  readonly file: string;
  readonly applied: boolean;
  readonly matches: readonly OpsRulesProseMatch[];
  readonly replacedLines: readonly number[];
  readonly backup: string | null;
  readonly remaining: readonly OpsRulesProseMatch[];
}

/** Detect (and with `apply`, replace) OPS-RULES prose cadence lines. Throws on a missing file or a refused test-universe apply. */
export function runOpsRulesCadence(opts: { file: string; apply?: boolean; now?: () => Date }): OpsRulesCadenceResult {
  const file = resolve(opts.file);
  if (!existsSync(file)) throw new Error(`OPS-RULES not found: ${file}`);
  if (opts.apply && inTestUniverse() && !isUnderTempDir(file)) {
    throw new Error(`refusing --apply in the test universe outside the temp dir: ${file}`);
  }
  const before = readFileSync(file, 'utf8');
  const matches = detectOpsRulesProseCadence(before);
  if (!opts.apply || matches.length === 0) {
    return { file, applied: false, matches, replacedLines: [], backup: null, remaining: opts.apply ? [] : matches };
  }
  const { text, replacedLines } = replaceOpsRulesProseCadence(before);
  const stamp = (opts.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const backup = `${file}.bak-cadence-${stamp}`;
  copyFileSync(file, backup);
  const tmp = `${file}.tmp-cadence-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  const remaining = detectOpsRulesProseCadence(readFileSync(file, 'utf8'));
  return { file, applied: true, matches, replacedLines, backup, remaining };
}

function excerpt(text: string): string {
  const t = text.trim();
  return t.length > excerptChars ? `${t.slice(0, excerptChars)}…` : t;
}

export function registerReleaseCadenceCommands(release: Command): void {
  const cadence = release.command('cadence').description('발행 주기 정본(graphs/policies/release-cadence.yaml) 과 운영 문서의 정합');
  cadence.command('ops-rules').description('OPS-RULES 의 발행 주기 산문 시각 줄 감지(기본 dry-run) · --apply = 정본 포인터 한 줄로 치환')
    .option('--file <path>', 'OPS-RULES.md 경로(기본 seat-state/OPS/OPS-RULES.md)')
    .option('--apply', '치환 적용(원자적 쓰기 · .bak-cadence-<stamp> 백업 · 남으면 exit 1)')
    .option('--json')
    .action((o: { file?: string; apply?: boolean; json?: boolean }) => {
      try {
        const r = runOpsRulesCadence({ file: o.file ?? defaultOpsRulesPath(), apply: o.apply });
        if (o.json) {
          process.stdout.write(`${JSON.stringify({ ok: r.remaining.length === 0 || !r.applied, ...r })}\n`);
        } else {
          for (const m of r.matches) console.log(`L${m.line} · ${m.pattern} · ${excerpt(m.text)}`);
          if (r.applied) {
            console.log(`applied: ${r.replacedLines.length} line(s) → graphs/policies/release-cadence.yaml pointer · backup ${r.backup}`);
            if (r.remaining.length) console.error(`⛔ still ${r.remaining.length} cadence prose line(s): ${r.remaining.map(m => `L${m.line}`).join(', ')}`);
          } else {
            console.log(`${r.matches.length} cadence prose line(s) in ${r.file}${o.apply ? '' : ' (dry-run · --apply to replace)'}`);
          }
        }
        if (r.applied && r.remaining.length) process.exitCode = 1;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (o.json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`); else console.error(`⛔ release cadence ops-rules: ${message}`);
        process.exitCode = 1;
      }
    });
}
