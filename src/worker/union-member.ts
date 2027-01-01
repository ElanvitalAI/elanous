import raw from '../../graphs/policies/union-live.yaml';

export interface UnionMember {
  captain: string; lease: string; unit: string; verb: string; ladderLevel: number;
}
export interface UnionMemberProgress {
  member: UnionMember; host: string;
  phase: 'started' | 'output' | 'lease-renewed' | 'done' | 'failed' | 'lost';
}
function memberPolicy(): { max: number; defaultLevel: number } {
  const max = raw.member?.max_ladder_level;
  const defaultLevel = raw.member?.default_ladder_level;
  if (!Number.isSafeInteger(max) || max < 0 || max > 6 || !Number.isSafeInteger(defaultLevel) || defaultLevel < 0 || defaultLevel > max)
    throw Error('Invalid union member ladder policy');
  return { max, defaultLevel };
}
export function unionMember(value: unknown): UnionMember {
  const m = value as UnionMember;
  const { max } = memberPolicy();
  if (!m || [m.captain, m.lease, m.unit, m.verb].some(v => typeof v !== 'string' || !v.trim())
      || !Number.isSafeInteger(m.ladderLevel) || m.ladderLevel < 0 || m.ladderLevel > max)
    throw Error('Invalid union member slice');
  return { captain: m.captain, lease: m.lease, unit: m.unit, verb: m.verb, ladderLevel: m.ladderLevel };
}
export function defaultMemberLadderLevel(): number {
  return memberPolicy().defaultLevel;
}
/** The child receives the same captain assignment in graph and CLI runtimes. */
export function unionMemberBrief(value: unknown): string {
  return value === undefined ? '' : `\n\nUnion member assignment: ${JSON.stringify(unionMember(value))}`;
}
