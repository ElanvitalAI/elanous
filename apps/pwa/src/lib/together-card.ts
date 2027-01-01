export type TogetherMemberStatus = 'working' | 'waiting' | 'done' | 'missing';

export interface TogetherMember {
  name: string;
  role: string;
  words: string;
  status: TogetherMemberStatus;
}

export interface TogetherCardData {
  answer: string;
  open: string;
  members: TogetherMember[];
  running: boolean;
  stopped?: boolean;
  progressId?: string;
  progressSeq?: number;
  round?: number;
}

export function togetherSummaryRequest(card: TogetherCardData): string {
  return `여기까지로 정리해 줘\n\n${card.members.map(member => `${member.name}: ${member.words}`).join('\n')}\n\n${card.open}`;
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function member(value: unknown): TogetherMember | undefined {
  const row = object(value);
  if (!row) return undefined;
  const name = text(row.name) ?? text(row.member) ?? text(row.displayName);
  const role = text(row.role);
  if (!name || !role) return undefined;
  const status = row.status ?? row.state;
  const normalized: TogetherMemberStatus = status === 'working' || status === 'waiting' || status === 'done' || status === 'missing' ? status : 'done';
  const words = text(row.words) ?? text(row.part) ?? (normalized === 'missing' ? '' : undefined);
  if (words === undefined) return undefined;
  return { name, role, words, status: normalized };
}

/** The only accepted wire shape for the work_together result. Invalid results stay on the ordinary work line. */
export function togetherCardFromResult(toolName: string, raw: unknown): TogetherCardData | null {
  if (toolName !== 'work_together') return null;
  const root = object(raw);
  const result = object(root?.result);
  const payload = object(root?.together) ?? object(result?.together) ?? (root?.together === undefined && root?.result === undefined ? root : undefined);
  if (!payload) return null;
  const answer = text(payload.answer);
  const open = typeof payload.open === 'string' ? payload.open : text(payload.unresolved) ?? text(payload.unresolvedQuestions);
  const rawMembers = payload.members;
  if (!answer || open === undefined || !Array.isArray(rawMembers) || (rawMembers.length === 0 && payload.stopped !== true)) return null;
  const members = rawMembers.map(member);
  if (members.some((value): value is undefined => value === undefined)) return null;
  const validMembers = members.filter((value): value is TogetherMember => value !== undefined);
  const round = typeof payload.round === 'number' && Number.isSafeInteger(payload.round) && payload.round > 0 ? payload.round : undefined;
  return { answer, open, members: validMembers, running: validMembers.some(m => m.status === 'working' || m.status === 'waiting'), ...(payload.stopped === true ? { stopped: true } : {}), ...(round === undefined ? {} : { round }) };
}
