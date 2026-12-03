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
  /** RELEASE-TAIL-DEVBUMP-B11: ACP agent.json path owning `"package": "elanous@<semver>"` (defaults to canonical agent.json). */
  readonly agentPackageFile?: string;
  /** RELEASE-NEXT-MD-CLEAR: optional `agent_package_line` rule (canonical policy ships strict SemVer; legacy shapes fall back to versionLine). */
  readonly agentPackageLine?: RegExp;
  readonly removalOnlyFiles: readonly string[];
  /** RELEASE-NEXT-MD-CLEAR: newly created `release/<v>-draft.md` skeleton files allowed in a dev-bump PR. */
  readonly newDraftFile?: RegExp;
  readonly newDraftLine?: RegExp;
  /** RELEASE-DEVBUMP-NEXTMD-CHECK-FU: release-pipeline version-dev-bump PR identity and land exemptions. */
  readonly devBumpBranch?: RegExp;
  readonly devBumpTitle?: RegExp;
  readonly landExemptions?: {
    readonly deletionDominantFiles: readonly string[];
    readonly skipNextMdB11: boolean;
  };
}

export function loadVersionBumpPolicy(root = join(import.meta.dir, '..', '..')): VersionBumpPolicy | null {
  try {
    const doc = parse(readFileSync(join(root, 'graphs', 'policies', 'review-exempt.yaml'), 'utf8')) as {
      version_bump_only?: {
        version_files?: unknown;
        version_line?: unknown;
        agent_package_file?: unknown;
        agent_package_line?: unknown;
        removal_only_files?: unknown;
        new_draft_file?: unknown;
        new_draft_line?: unknown;
        dev_bump_branch?: unknown;
        dev_bump_title?: unknown;
        land_exemptions?: {
          deletion_dominant_files?: unknown;
          skip_next_md_b11?: unknown;
        };
      };
    };
    const p = doc.version_bump_only;
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    if (!p || typeof p.version_line !== 'string' || !strs(p.version_files).includes('package.json')) return null;
    // RELEASE-NEXT-MD-CLEAR: `agent_package_line` is optional for backward compatibility, but the
    // canonical policy table ships it; a missing rule falls back to version_line alone (legacy shape).
    const agentPackageFile = typeof p.agent_package_file === 'string' ? p.agent_package_file : undefined;
    const agentPackageLine = typeof p.agent_package_line === 'string' ? new RegExp(p.agent_package_line, 'u') : null;
    const hasDraft = typeof p.new_draft_file === 'string' && typeof p.new_draft_line === 'string';
    const exemptions = p.land_exemptions;
    const landExemptions = exemptions && typeof exemptions === 'object'
      ? {
        deletionDominantFiles: strs(exemptions.deletion_dominant_files),
        skipNextMdB11: exemptions.skip_next_md_b11 === true,
      }
      : undefined;
    return {
      versionFiles: strs(p.version_files),
      versionLine: new RegExp(p.version_line, 'u'),
      ...(agentPackageFile ? { agentPackageFile } : {}),
      ...(agentPackageLine ? { agentPackageLine } : {}),
      removalOnlyFiles: strs(p.removal_only_files),
      ...(hasDraft ? { newDraftFile: new RegExp(p.new_draft_file as string, 'u'), newDraftLine: new RegExp(p.new_draft_line as string, 'u') } : {}),
      ...(typeof p.dev_bump_branch === 'string' ? { devBumpBranch: new RegExp(p.dev_bump_branch, 'u') } : {}),
      ...(typeof p.dev_bump_title === 'string' ? { devBumpTitle: new RegExp(p.dev_bump_title, 'u') } : {}),
      ...(landExemptions ? { landExemptions } : {}),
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
  const agentJsonFile = policy.agentPackageFile ?? 'integrations/acp-registry/elanous/agent.json';
  // RELEASE-NEXT-MD-CLEAR: agent.json npx package 줄의 실제 이동을 판정한다 — `-`/`+` 정규식 일치만으로
  // «번프됐다»고 세우면 제거한 줄을 같은 텍스트로 되살리는 스푸핑이 통과한다. 제거·추가 줄을 캡처해
  // 서로 달라야 번프로 인정한다(fail-closed).
  let removedPackageLine: string | null = null;
  let addedPackageLine: string | null = null;
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/u.exec(line);
    if (head) {
      // RELEASE-NEXT-MD-CLEAR: 섹션 경계에서 닫는다 — agent.json 다음에 next.md·draft 등 다른 파일이
      // 오는 실물 dev-bump 꼴에서 트레일링 가드가 판단해야 한다(헤드마다 리셋하면 플래그가 항상 죽는다).
      if (file === agentJsonFile && policy.agentPackageLine) {
        const guard = agentPackageLineGuard(removedPackageLine, addedPackageLine);
        if (!guard.ok) return { ok: false, reason: `${agentJsonFile}: ${guard.reason}` };
      }
      file = head[2]!;
      isNewFile = false;
      removedPackageLine = null;
      addedPackageLine = null;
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
    const content = line.slice(1);
    if (file === agentJsonFile && policy.agentPackageLine?.test(content)) {
      // RELEASE-NEXT-MD-CLEAR: agent.json's npx `"package": "elanous@<semver>"` line moves in the
      // same dev-bump commit; removed and added lines are captured so the trailing guard can require an actual move.
      if (sign === '-') removedPackageLine = content;
      else if (sign === '+') addedPackageLine = content;
      continue;
    }
    if (!policy.versionLine.test(content)) return { ok: false, reason: `${file}: non-version line` };
    if (file === 'package.json') packageVersion = true;
  }
  if (!packageVersion) return { ok: false, reason: 'package.json version unchanged' };
  if (file === agentJsonFile && policy.agentPackageLine) {
    const guard = agentPackageLineGuard(removedPackageLine, addedPackageLine);
    if (!guard.ok) return { ok: false, reason: `${agentJsonFile}: ${guard.reason}` };
  }
  return { ok: true, files };
}

/** RELEASE-NEXT-MD-CLEAR: the agent.json npx package line must actually move (`-` ≠ `+`). */
function agentPackageLineGuard(
  removed: string | null,
  added: string | null,
): { ok: true } | { ok: false; reason: string } {
  if (added === null) return { ok: false, reason: 'npx package line unchanged' };
  if (removed !== null && removed === added) return { ok: false, reason: 'npx package line unchanged' };
  return { ok: true };
}

export type ReleaseDevBumpIdentityVerdict =
  | {
    ok: true;
    files: string[];
    exemptDeletionDominantFiles: readonly string[];
    skipNextMdB11: boolean;
  }
  | { ok: false; reason: string };

/**
 * RELEASE-DEVBUMP-NEXTMD-CHECK-FU: verify both release-pipeline version-dev-bump PR identity
 * (branch/title per `graphs/policies/review-exempt.yaml`) and strict `version_bump_only` diff shape.
 * Fails closed if either the diff or PR identity does not match.
 */
export function isReleaseDevBumpPrIdentity(
  input: { diff: string; branch?: string; title?: string },
  policy: VersionBumpPolicy,
): ReleaseDevBumpIdentityVerdict {
  const bump = versionBumpOnly(input.diff, policy);
  if (!bump.ok) return bump;
  const branch = input.branch?.trim() ?? '';
  const title = input.title?.trim() ?? '';
  if (!branch && !title) {
    return { ok: false, reason: 'missing branch and title for version-dev-bump PR identity' };
  }
  if (branch && policy.devBumpBranch && !policy.devBumpBranch.test(branch)) {
    return { ok: false, reason: `branch ${branch} is not a release version-dev-bump branch` };
  }
  if (title && policy.devBumpTitle && !policy.devBumpTitle.test(title)) {
    return { ok: false, reason: `title ${title} is not a release version-dev-bump title` };
  }
  const branchMatched = Boolean(branch && policy.devBumpBranch?.test(branch));
  const titleMatched = Boolean(title && policy.devBumpTitle?.test(title));
  if (!branchMatched && !titleMatched) {
    return { ok: false, reason: 'policy has no matching version-dev-bump PR identity rule' };
  }
  return {
    ok: true,
    files: bump.files,
    exemptDeletionDominantFiles: policy.landExemptions?.deletionDominantFiles ?? [],
    skipNextMdB11: policy.landExemptions?.skipNextMdB11 === true,
  };
}
