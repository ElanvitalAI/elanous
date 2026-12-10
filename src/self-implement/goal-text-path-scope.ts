import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const EXCLUDED_LINE_PREFIXES = [
  '경계:',
  'Boundary decision:',
  'UNVERIFIABLE:',
  '출처:',
  'Command help probe:',
  'Scope-boundary candidates',
  'If adopted, state each boundary',
] as const;

/** Earlier English metadata labels (case-insensitive) kept from the first landed piece. */
const EXCLUDED_ENGLISH_SCOPE_LINE = /^(?:excluded boundary|boundary decision|decision|diagnostic)\s*:/i;

function normalizedLine(line: string): string {
  let normalized = line;
  let previous: string;
  do {
    previous = normalized;
    normalized = normalized.replace(/^\s*(?:(?:[-*+]\s+)|(?:>\s*))/, '');
  } while (normalized !== previous);
  return normalized;
}

function isLevelTwoHeading(line: string): boolean {
  return /^## (?!#)/.test(normalizedLine(line));
}

function isExcludedLine(line: string): boolean {
  const normalized = normalizedLine(line);
  return EXCLUDED_LINE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
    || EXCLUDED_ENGLISH_SCOPE_LINE.test(normalized)
    || /^(?:⭐|⛔|⏸️) 결정 \d+:/.test(normalized);
}

/** Removes goal-document metadata lines (boundary, diagnostic, source, guidance, SCOPE BOUNDARY section)
 *  that must not become implementation path candidates. Retained lines keep their own line endings. */
export function targetScopedGoalText(text: string): string {
  const lines = text.matchAll(/.*(?:\r\n|\n|\r|$)/g);
  let result = '';
  let inScopeBoundary = false;

  for (const match of lines) {
    const unit = match[0];
    if (!unit) continue;
    const line = unit.replace(/\r\n|\n|\r$/, '');
    const normalized = normalizedLine(line);
    if (/^## SCOPE BOUNDARY\s*$/.test(normalized)) {
      inScopeBoundary = true;
      continue;
    }
    if (inScopeBoundary) {
      if (isLevelTwoHeading(line)) inScopeBoundary = false;
      else continue;
    }
    if (!isExcludedLine(line)) result += unit;
  }

  return result;
}

export interface PlainFolderArmSpec {
  readonly id: string;
  readonly folderRoot: string;
}

export interface ArmGoalPathScope {
  readonly scopedText: string;
  readonly existingPaths: readonly string[];
  readonly newTargetPaths: readonly string[];
  readonly rejectedPaths: readonly string[];
}

export interface PlainFolderArmScopeResult {
  readonly armId: string;
  readonly folderRoot: string;
  readonly goals: readonly ArmGoalPathScope[];
}

const ARM_PATH_TOKEN_RE = /^[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*\.[A-Za-z0-9]{1,8}$/;
const TOKEN_TRIM_RE = /^[`([{"']+|[`)\]}".,;:!?…。！？]+$/gu;

function isInsideRoot(candidate: string, realRoot: string): boolean {
  const rel = relative(realRoot, candidate);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function classifyScopedToken(
  token: string,
  realRoot: string,
): 'existing' | 'new' | 'rejected' {
  if (isAbsolute(token) || token.includes('..') || token.includes(':') || !ARM_PATH_TOKEN_RE.test(token)) {
    return 'rejected';
  }
  const absTarget = resolve(realRoot, token);
  if (!isInsideRoot(absTarget, realRoot)) return 'rejected';

  let current = realRoot;
  const parts = relative(realRoot, absTarget).split(sep).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i]!);
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'new';
      return 'rejected';
    }
    if (stat.isSymbolicLink()) {
      try {
        const real = realpathSync(current);
        if (!isInsideRoot(real, realRoot)) return 'rejected';
        current = real;
        stat = lstatSync(current);
      } catch {
        return 'rejected';
      }
    }
    const isLast = i === parts.length - 1;
    if (!isLast && !stat.isDirectory()) return 'rejected';
    if (isLast) return stat.isFile() ? 'existing' : 'rejected';
  }
  return 'rejected';
}

function extractCandidateTokens(scopedText: string): { validShapes: string[]; badShapes: string[] } {
  const validShapes: string[] = [];
  const badShapes: string[] = [];
  const seen = new Set<string>();

  for (const raw of scopedText.split(/\s+/)) {
    const token = raw.replace(TOKEN_TRIM_RE, '');
    if (!token || seen.has(token) || !/\.[A-Za-z0-9]{1,8}$/.test(token)) continue;
    seen.add(token);
    if (isAbsolute(token) || token.includes('..') || token.includes(':')) {
      badShapes.push(token);
      continue;
    }
    if (ARM_PATH_TOKEN_RE.test(token)) validShapes.push(token);
  }
  return { validShapes, badShapes };
}

/**
 * Scope the same list of goal prompts independently across multiple plain-folder arms.
 * Each arm resolves candidate paths exclusively against its own real directory root so
 * sibling files, boundary metadata, or path traversals cannot cross between arms.
 */
export function scopeGoalPathsAcrossPlainFolderArms(
  arms: readonly PlainFolderArmSpec[],
  goals: readonly string[],
): PlainFolderArmScopeResult[] {
  return arms.map((arm) => {
    const realRoot = realpathSync(resolve(arm.folderRoot));
    const scopedGoals = goals.map((goal): ArmGoalPathScope => {
      const scopedText = targetScopedGoalText(goal);
      const { validShapes, badShapes } = extractCandidateTokens(scopedText);
      const existingPaths: string[] = [];
      const newTargetPaths: string[] = [];
      const rejectedPaths: string[] = [...badShapes];

      for (const token of validShapes) {
        const verdict = classifyScopedToken(token, realRoot);
        if (verdict === 'existing') existingPaths.push(token);
        else if (verdict === 'new') newTargetPaths.push(token);
        else rejectedPaths.push(token);
      }
      return { scopedText, existingPaths, newTargetPaths, rejectedPaths };
    });
    return { armId: arm.id, folderRoot: realRoot, goals: scopedGoals };
  });
}
