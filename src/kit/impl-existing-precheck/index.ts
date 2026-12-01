import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type PrecheckVerdict = 'already_exists' | 'partial' | 'none';
export type PrecheckVerdictKo = '이미 있음' | '부분 있음' | '없음';
export type PrecheckRecommendedAction =
  | 'verify_and_record_only'
  | 'extend_or_wire'
  | 'implement_new';

export interface ImplExistingPrecheckPolicy {
  schema: number;
  minKeywordLength: number;
  maxMatchesPerSource: number;
  partialCodeMatchThreshold: number;
  strongCodeMatchThreshold: number;
  strongMergedPrMatchWeight: number;
  openPrExactMatchWeight: number;
  targetPathMatchWeight: number;
  keywordMatchWeight: number;
  alreadyExistsScoreThreshold: number;
  partialScoreThreshold: number;
  gitGrepTimeoutMs: number;
}

export interface PrecheckPrRecord {
  number: number;
  title: string;
  body?: string;
  state: 'merged' | 'open';
  headRef?: string;
  url?: string;
  files?: readonly string[];
}

export interface PrecheckCodeHitInput {
  path: string;
  line: number;
  snippet: string;
  matchedTerm?: string;
}

export interface PrecheckPrHit {
  number: number;
  title: string;
  state: 'merged' | 'open';
  headRef?: string;
  url?: string;
  exactCellMatch: boolean;
  matchedTerms: string[];
  pathOverlap: string[];
}

export interface PrecheckCodeHit {
  path: string;
  line: number;
  snippet: string;
  matchedTerm: string;
  exactCellMatch: boolean;
  inTargetPath: boolean;
}

export interface PrecheckInput {
  cellId: string;
  targetPaths?: readonly string[];
  keywords?: readonly string[];
  mergedPrs: readonly PrecheckPrRecord[];
  openPrs: readonly PrecheckPrRecord[];
  codeHits: readonly PrecheckCodeHitInput[];
}

export interface PrecheckReport {
  cellId: string;
  verdict: PrecheckVerdict;
  verdictKo: PrecheckVerdictKo;
  recommendedAction: PrecheckRecommendedAction;
  score: number;
  mergedPrHits: PrecheckPrHit[];
  openPrHits: PrecheckPrHit[];
  codeHits: PrecheckCodeHit[];
  reasons: string[];
  evidenceLine: string;
  canonicalDigest: string;
}

export interface PrecheckEvidenceRecord {
  cellId: string;
  verdict: PrecheckVerdict;
  verdictKo: PrecheckVerdictKo;
  recommendedAction: PrecheckRecommendedAction;
  evidenceLine: string;
  checkedAtMs: number;
  canonicalDigest: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/impl-existing-precheck.yaml',
);

export function loadImplExistingPrecheckPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): ImplExistingPrecheckPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<ImplExistingPrecheckPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid impl-existing-precheck policy at ${policyPath}`);
  }
  const fields: (keyof ImplExistingPrecheckPolicy)[] = [
    'schema',
    'minKeywordLength',
    'maxMatchesPerSource',
    'partialCodeMatchThreshold',
    'strongCodeMatchThreshold',
    'strongMergedPrMatchWeight',
    'openPrExactMatchWeight',
    'targetPathMatchWeight',
    'keywordMatchWeight',
    'alreadyExistsScoreThreshold',
    'partialScoreThreshold',
    'gitGrepTimeoutMs',
  ];
  for (const key of fields) {
    if (typeof parsed[key] !== 'number' || !Number.isFinite(parsed[key])) {
      throw new Error(`Missing or invalid numeric policy field "${key}" in ${policyPath}`);
    }
  }
  return parsed as ImplExistingPrecheckPolicy;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsToken(haystack: string, needle: string): boolean {
  if (!needle) return false;
  const re = new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(needle)}($|[^A-Za-z0-9_-])`, 'i');
  return re.test(haystack);
}

function normalizePath(p: string): string {
  return p.trim().replace(/^\/+/, '').replace(/\\/g, '/');
}

function pathMatchesTarget(filePath: string, targetPaths: readonly string[]): boolean {
  const norm = normalizePath(filePath);
  for (const target of targetPaths) {
    if (norm === target || norm.startsWith(`${target}/`) || target.startsWith(`${norm}/`)) {
      return true;
    }
  }
  return false;
}

function verdictToKo(verdict: PrecheckVerdict): PrecheckVerdictKo {
  switch (verdict) {
    case 'already_exists':
      return '이미 있음';
    case 'partial':
      return '부분 있음';
    case 'none':
      return '없음';
  }
}

function verdictToAction(verdict: PrecheckVerdict): PrecheckRecommendedAction {
  switch (verdict) {
    case 'already_exists':
      return 'verify_and_record_only';
    case 'partial':
      return 'extend_or_wire';
    case 'none':
      return 'implement_new';
  }
}

function matchPrs(
  prs: readonly PrecheckPrRecord[],
  cellId: string,
  keywords: readonly string[],
  targetPaths: readonly string[],
  limit: number,
): PrecheckPrHit[] {
  const hits: PrecheckPrHit[] = [];
  for (const pr of prs) {
    const combined = [pr.title, pr.body ?? '', pr.headRef ?? ''].join('\n');
    const exactCellMatch = containsToken(combined, cellId);
    const matchedTerms: string[] = [];
    if (exactCellMatch) matchedTerms.push(cellId);
    for (const kw of keywords) {
      if (containsToken(combined, kw)) {
        matchedTerms.push(kw);
      }
    }
    const prFiles = (pr.files ?? []).map(normalizePath).filter(Boolean);
    const pathOverlap = prFiles
      .filter((f) => pathMatchesTarget(f, targetPaths))
      .sort((a, b) => a.localeCompare(b));

    if (exactCellMatch || matchedTerms.length > 0 || pathOverlap.length > 0) {
      hits.push({
        number: pr.number,
        title: pr.title,
        state: pr.state,
        headRef: pr.headRef,
        url: pr.url,
        exactCellMatch,
        matchedTerms: [...new Set(matchedTerms)].sort((a, b) => a.localeCompare(b)),
        pathOverlap,
      });
    }
  }
  return hits
    .sort((a, b) => Number(b.exactCellMatch) - Number(a.exactCellMatch) || a.number - b.number)
    .slice(0, limit);
}

function matchCodeHits(
  rawHits: readonly PrecheckCodeHitInput[],
  cellId: string,
  keywords: readonly string[],
  targetPaths: readonly string[],
  limit: number,
): PrecheckCodeHit[] {
  const seen = new Set<string>();
  const hits: PrecheckCodeHit[] = [];
  for (const raw of rawHits) {
    const normPath = normalizePath(raw.path);
    const key = `${normPath}:${raw.line}`;
    if (!normPath || seen.has(key)) continue;

    const exactCellMatch =
      containsToken(raw.snippet, cellId) ||
      containsToken(normPath, cellId) ||
      (raw.matchedTerm ? raw.matchedTerm.toUpperCase() === cellId.toUpperCase() : false);

    let matchedTerm = raw.matchedTerm?.trim() ?? '';
    if (!matchedTerm) {
      if (exactCellMatch) {
        matchedTerm = cellId;
      } else {
        const kw = keywords.find((k) => containsToken(raw.snippet, k) || containsToken(normPath, k));
        matchedTerm = kw ?? '';
      }
    }
    const inTargetPath = pathMatchesTarget(normPath, targetPaths);
    if (!exactCellMatch && !matchedTerm && !inTargetPath) continue;

    seen.add(key);
    hits.push({
      path: normPath,
      line: raw.line,
      snippet: raw.snippet.trim(),
      matchedTerm: matchedTerm || normPath,
      exactCellMatch,
      inTargetPath,
    });
  }
  return hits
    .sort(
      (a, b) =>
        Number(b.exactCellMatch) - Number(a.exactCellMatch) ||
        Number(b.inTargetPath) - Number(a.inTargetPath) ||
        a.path.localeCompare(b.path) ||
        a.line - b.line,
    )
    .slice(0, limit);
}

export function formatPrecheckEvidenceLine(params: {
  cellId: string;
  verdict: PrecheckVerdict;
  verdictKo: PrecheckVerdictKo;
  recommendedAction: PrecheckRecommendedAction;
  mergedPrHits: readonly PrecheckPrHit[];
  openPrHits: readonly PrecheckPrHit[];
  codeHits: readonly PrecheckCodeHit[];
}): string {
  const mergedList = params.mergedPrHits.map((p) => `#${p.number}`).join(',');
  const openList = params.openPrHits.map((p) => `#${p.number}`).join(',');
  const uniqueFiles = new Set(params.codeHits.map((c) => c.path)).size;
  return `[IMPL-EXISTING-PRECHECK] cell=${params.cellId} verdict=${params.verdictKo}(${params.verdict}) action=${params.recommendedAction} merged=[${mergedList}] open=[${openList}] main_files=${uniqueFiles}`;
}

export function evaluateImplExistingPrecheck(
  input: PrecheckInput,
  options?: { policy?: ImplExistingPrecheckPolicy },
): PrecheckReport {
  const policy = options?.policy ?? loadImplExistingPrecheckPolicy();
  const cellId = input.cellId.trim();
  if (!cellId) {
    throw new Error('cellId must be a non-empty string');
  }

  const targetPaths = [...new Set((input.targetPaths ?? []).map(normalizePath).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b),
  );
  const keywords = [
    ...new Set(
      (input.keywords ?? [])
        .map((k) => k.trim())
        .filter((k) => k.length >= policy.minKeywordLength && k.toUpperCase() !== cellId.toUpperCase()),
    ),
  ].sort((a, b) => a.localeCompare(b));

  const mergedPrHits = matchPrs(
    input.mergedPrs,
    cellId,
    keywords,
    targetPaths,
    policy.maxMatchesPerSource,
  );
  const openPrHits = matchPrs(
    input.openPrs,
    cellId,
    keywords,
    targetPaths,
    policy.maxMatchesPerSource,
  );
  const codeHits = matchCodeHits(
    input.codeHits,
    cellId,
    keywords,
    targetPaths,
    policy.maxMatchesPerSource,
  );

  const reasons: string[] = [];
  let score = 0;

  const hasExactMergedPr = mergedPrHits.some((p) => p.exactCellMatch);
  const hasExactOpenPr = openPrHits.some((p) => p.exactCellMatch);
  const hasExactMainCode = codeHits.some((c) => c.exactCellMatch);
  const hasExactMainInTarget = codeHits.some((c) => c.exactCellMatch && c.inTargetPath);
  const hasTargetPathCode = codeHits.some((c) => c.inTargetPath);

  if (hasExactMergedPr) {
    score += policy.strongMergedPrMatchWeight;
    reasons.push('merged_pr_exact_cell_match');
  }
  if (hasExactOpenPr) {
    score += policy.openPrExactMatchWeight;
    reasons.push('open_pr_exact_cell_match');
  }
  if (hasExactMainInTarget) {
    score += policy.strongMergedPrMatchWeight;
    reasons.push('main_code_exact_cell_and_target_path');
  } else if (hasExactMainCode) {
    score += policy.targetPathMatchWeight;
    reasons.push('main_code_exact_cell_match');
  }
  if (hasTargetPathCode && !hasExactMainInTarget) {
    score += policy.targetPathMatchWeight;
    reasons.push('main_code_target_path_overlap');
  }
  if (mergedPrHits.some((p) => p.pathOverlap.length > 0) && !hasExactMergedPr) {
    score += policy.targetPathMatchWeight;
    reasons.push('merged_pr_target_path_overlap');
  }
  if (openPrHits.some((p) => p.pathOverlap.length > 0) && !hasExactOpenPr) {
    score += policy.keywordMatchWeight;
    reasons.push('open_pr_target_path_overlap');
  }
  if (
    codeHits.length >= policy.partialCodeMatchThreshold &&
    !hasExactMainCode &&
    !hasTargetPathCode
  ) {
    score += policy.keywordMatchWeight;
    reasons.push('main_code_keyword_match');
  }
  if (mergedPrHits.length > 0 && !hasExactMergedPr && mergedPrHits.every((p) => p.pathOverlap.length === 0)) {
    score += policy.keywordMatchWeight;
    reasons.push('merged_pr_keyword_match');
  }
  if (openPrHits.length > 0 && !hasExactOpenPr && openPrHits.every((p) => p.pathOverlap.length === 0)) {
    score += policy.keywordMatchWeight;
    reasons.push('open_pr_keyword_match');
  }

  let verdict: PrecheckVerdict;
  const hasLandedSignal = hasExactMergedPr || hasExactMainInTarget || mergedPrHits.length > 0 || codeHits.length >= policy.strongCodeMatchThreshold;
  if (hasExactMergedPr || hasExactMainInTarget) {
    verdict = 'already_exists';
  } else if (score >= policy.alreadyExistsScoreThreshold && hasLandedSignal && !hasExactOpenPr) {
    verdict = 'already_exists';
  } else if (hasExactOpenPr || score >= policy.partialScoreThreshold) {
    verdict = 'partial';
  } else {
    verdict = 'none';
    reasons.push('no_existing_pr_or_main_code_match');
  }

  const verdictKo = verdictToKo(verdict);
  const recommendedAction = verdictToAction(verdict);
  const evidenceLine = formatPrecheckEvidenceLine({
    cellId,
    verdict,
    verdictKo,
    recommendedAction,
    mergedPrHits,
    openPrHits,
    codeHits,
  });

  const canonicalPayload = JSON.stringify({
    cellId,
    verdict,
    recommendedAction,
    score,
    mergedPrHits,
    openPrHits,
    codeHits,
    reasons,
    evidenceLine,
  });
  const canonicalDigest = createHash('sha256').update(canonicalPayload).digest('hex');

  return {
    cellId,
    verdict,
    verdictKo,
    recommendedAction,
    score,
    mergedPrHits,
    openPrHits,
    codeHits,
    reasons,
    evidenceLine,
    canonicalDigest,
  };
}

export function buildPrecheckEvidenceRecord(
  report: PrecheckReport,
  checkedAtMs: number,
): PrecheckEvidenceRecord {
  return {
    cellId: report.cellId,
    verdict: report.verdict,
    verdictKo: report.verdictKo,
    recommendedAction: report.recommendedAction,
    evidenceLine: report.evidenceLine,
    checkedAtMs,
    canonicalDigest: report.canonicalDigest,
  };
}

export function formatPrecheckMarkdown(report: PrecheckReport): string {
  const lines: string[] = [
    `### IMPL-EXISTING-PRECHECK: ${report.cellId}`,
    `- Verdict: **${report.verdictKo}** (\`${report.verdict}\`) · Action: \`${report.recommendedAction}\` · Score: ${report.score}`,
    `- Reasons: ${report.reasons.join(', ')}`,
    `- Merged PR hits (${report.mergedPrHits.length}): ${report.mergedPrHits.map((p) => `#${p.number} (${p.title})`).join('; ') || 'none'}`,
    `- Open PR hits (${report.openPrHits.length}): ${report.openPrHits.map((p) => `#${p.number} (${p.title})`).join('; ') || 'none'}`,
    `- Main code hits (${report.codeHits.length}): ${report.codeHits.map((c) => `${c.path}:${c.line}`).join(', ') || 'none'}`,
    `- Evidence: \`${report.evidenceLine}\``,
  ];
  return lines.join('\n');
}

/** Local zero-GraphQL git grep adapter against a ref (default origin/main). */
export function grepMainCodeForPrecheck(
  repoDir: string,
  terms: readonly string[],
  options?: { ref?: string; pathspecs?: readonly string[]; policy?: ImplExistingPrecheckPolicy },
): PrecheckCodeHitInput[] {
  const policy = options?.policy ?? loadImplExistingPrecheckPolicy();
  const ref = options?.ref ?? 'origin/main';
  const pathspecs = options?.pathspecs ?? ['src/', 'graphs/'];
  const cleanTerms = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= policy.minKeywordLength))];
  const hits: PrecheckCodeHitInput[] = [];

  for (const term of cleanTerms) {
    try {
      const out = execFileSync(
        'git',
        ['-C', repoDir, 'grep', '-n', '-I', '--fixed-strings', '-i', term, ref, '--', ...pathspecs],
        { encoding: 'utf8', timeout: policy.gitGrepTimeoutMs, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      for (const rawLine of out.split('\n')) {
        if (!rawLine) continue;
        const prefix = `${ref}:`;
        const trimmed = rawLine.startsWith(prefix) ? rawLine.slice(prefix.length) : rawLine;
        const firstColon = trimmed.indexOf(':');
        if (firstColon === -1) continue;
        const secondColon = trimmed.indexOf(':', firstColon + 1);
        if (secondColon === -1) continue;
        const path = trimmed.slice(0, firstColon);
        const lineNum = Number.parseInt(trimmed.slice(firstColon + 1, secondColon), 10);
        const snippet = trimmed.slice(secondColon + 1);
        if (!Number.isFinite(lineNum)) continue;
        hits.push({ path, line: lineNum, snippet, matchedTerm: term });
        if (hits.length >= policy.maxMatchesPerSource) return hits;
      }
    } catch {
      // git grep exits 1 when no matches are found; treat as zero hits for this term.
    }
  }
  return hits;
}
