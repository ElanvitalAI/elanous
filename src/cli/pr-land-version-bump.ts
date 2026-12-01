// REVIEW-EXEMPT · version-bump-only (OP 11-30 06:2x · RELEASE-CUT-TRIGGER-OWNER): the 0.3.40 dev-bump PR stopped at
// «✗ ancestor-auto: review-missing» and main stayed on the old -dev line. A PR whose diff only moves version lines (and
// empties shipped lines of release/next.md) has nothing to review. The shape is a policy table
// (graphs/policies/review-exempt.yaml); this module only reads a `git diff -U0` against it.
// 세 얼굴: 관측 = the land transcript line «✓ overlap-evidence: version-bump-only …» ⊕ the land ledger row ·
//          판단 근거 = the policy table (no LLM) · 수복과 인계 = any other line or file → not exempt (the review gate as before);
//          an unreadable policy → not exempt.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export interface VersionBumpPolicy {
  readonly versionFiles: readonly string[];
  readonly versionLine: RegExp;
  readonly removalOnlyFiles: readonly string[];
  /** RELEASE-NEXT-MD-CLEAR: newly created `release/<v>-draft.md` skeleton files allowed in a dev-bump PR. */
  readonly newDraftFile?: RegExp;
  readonly newDraftLine?: RegExp;
}

export function loadVersionBumpPolicy(root = join(import.meta.dir, '..', '..')): VersionBumpPolicy | null {
  try {
    const doc = parse(readFileSync(join(root, 'graphs', 'policies', 'review-exempt.yaml'), 'utf8')) as {
      version_bump_only?: {
        version_files?: unknown;
        version_line?: unknown;
        removal_only_files?: unknown;
        new_draft_file?: unknown;
        new_draft_line?: unknown;
      };
    };
    const p = doc.version_bump_only;
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    if (!p || typeof p.version_line !== 'string' || !strs(p.version_files).includes('package.json')) return null;
    const hasDraft = typeof p.new_draft_file === 'string' && typeof p.new_draft_line === 'string';
    return {
      versionFiles: strs(p.version_files),
      versionLine: new RegExp(p.version_line, 'u'),
      removalOnlyFiles: strs(p.removal_only_files),
      ...(hasDraft ? { newDraftFile: new RegExp(p.new_draft_file as string, 'u'), newDraftLine: new RegExp(p.new_draft_line as string, 'u') } : {}),
    };
  } catch { return null; }
}

/** Pure: is this `git diff -U0` a version-bump-only change under `policy`? */
export function versionBumpOnly(diff: string, policy: VersionBumpPolicy): { ok: true; files: string[] } | { ok: false; reason: string } {
  const files: string[] = [];
  let file: string | null = null;
  let kind: 'version' | 'removal' | 'new-draft' | null = null;
  let isNewFile = false;
  let packageVersion = false;
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/u.exec(line);
    if (head) {
      file = head[2]!;
      isNewFile = false;
      if (policy.versionFiles.includes(file)) kind = 'version';
      else if (policy.removalOnlyFiles.includes(file)) kind = 'removal';
      else if (policy.newDraftFile?.test(file)) kind = 'new-draft';
      else return { ok: false, reason: `file ${file} is not a version file` };
      files.push(file); continue;
    }
    if (/^new file mode /u.test(line) || line === '--- /dev/null') { isNewFile = true; continue; }
    if (/^(---|\+\+\+) /u.test(line) || /^(index|@@|deleted file|old mode|new mode|similarity|rename)/u.test(line) || line === '' || line.startsWith('\\')) continue;
    if (!file || !kind) return { ok: false, reason: 'unparsed diff' };
    const sign = line[0];
    if (sign !== '+' && sign !== '-') continue;
    if (kind === 'removal') { if (sign === '+') return { ok: false, reason: `${file}: added line` }; continue; }
    if (kind === 'new-draft') {
      if (!isNewFile) return { ok: false, reason: `${file}: existing draft modified` };
      if (sign !== '+') return { ok: false, reason: `${file}: removed line` };
      if (!policy.newDraftLine?.test(line.slice(1))) return { ok: false, reason: `${file}: non-skeleton draft line` };
      continue;
    }
    if (!policy.versionLine.test(line.slice(1))) return { ok: false, reason: `${file}: non-version line` };
    if (file === 'package.json') packageVersion = true;
  }
  if (!packageVersion) return { ok: false, reason: 'package.json version unchanged' };
  return { ok: true, files };
}
