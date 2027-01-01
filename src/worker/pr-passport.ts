export interface PrPassport {
  readonly sourcePr?: number;
  readonly handoff?: string;
  readonly handoffRef?: string;
  readonly overlapFiles: readonly string[];
  readonly overlapGoals: readonly string[];
}

interface PassportGoal {
  readonly id?: string;
  readonly pr?: number;
  readonly files?: readonly string[];
  readonly handoffIn?: string;
  readonly handoffRef?: string;
}

interface PassportParams {
  readonly handoffIn?: unknown;
  readonly handoffRef?: unknown;
}

function validPr(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text || undefined;
}

export function buildPrPassport(
  goal: PassportGoal,
  goals: readonly PassportGoal[],
  params: PassportParams = {},
): PrPassport | undefined {
  const siblingGoals = goals.filter((candidate) => candidate !== goal && (!goal.id || !candidate.id || candidate.id !== goal.id));
  const ownFiles = new Set(goal.files ?? []);
  const overlapFiles = [...new Set(
    siblingGoals.flatMap((candidate) => (candidate.files ?? []).filter((file) => ownFiles.has(file))),
  )].sort();
  const overlapGoals = siblingGoals
    .filter((candidate) => (candidate.files ?? []).some((file) => ownFiles.has(file)))
    .map((candidate) => cleanText(candidate.id))
    .filter((id): id is string => Boolean(id))
    .sort();
  const sourcePr = validPr(goal.pr) ? goal.pr : undefined;
  const handoff = cleanText(goal.handoffIn) ?? cleanText(params.handoffIn);
  const handoffRef = cleanText(goal.handoffRef) ?? cleanText(params.handoffRef);
  if (sourcePr === undefined && !handoff && !handoffRef && overlapFiles.length === 0) return undefined;
  return { ...(sourcePr === undefined ? {} : { sourcePr }), ...(handoff ? { handoff } : {}), ...(handoffRef ? { handoffRef } : {}), overlapFiles, overlapGoals };
}

export function renderPrPassport(passport: PrPassport | undefined): string {
  if (!passport) return '';
  const lines = ['PR-PASSPORT (worker startup)'];
  if (passport.sourcePr !== undefined) lines.push(`source PR: #${passport.sourcePr}`);
  if (passport.handoff) lines.push(`handoff: ${passport.handoff}`);
  if (passport.handoffRef) lines.push(`handoff ref: ${passport.handoffRef}`);
  if (passport.overlapFiles.length) lines.push(`overlap files: ${passport.overlapFiles.join(', ')}`);
  if (passport.overlapGoals.length) lines.push(`overlap goals: ${passport.overlapGoals.join(', ')}`);
  return `\n\n${lines.join('\n')}\n`;
}
