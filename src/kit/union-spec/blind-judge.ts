/** Point-by-point aggregation for already anonymized answers.
 * Callers must remove provenance from answers and context before calling this function.
 */
export type PointStatus = 'found' | 'not found' | 'wrong' | 'not sure';
export interface PointJudgment { status: PointStatus; quote?: string }
export interface BlindResult { points: PointJudgment[]; found: number; wrong: number; falseClaims: { sentence: string; reason: string }[] }
export type Judge = (prompt: string, signal: AbortSignal) => Promise<string>;

type RoundStatus = Exclude<PointStatus, 'not sure'>;
interface RoundPoint { status: RoundStatus; quote?: string }

function parseRound(text: string, answers: readonly string[], points: readonly string[]): { points: RoundPoint[][]; claims: { sentence: string; reason: string }[][] } {
  const value: unknown = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gu, ''));
  const envelope = !Array.isArray(value) && value && typeof value === 'object' ? value as { points?: unknown; falseClaims?: unknown } : undefined;
  const rows = envelope ? envelope.points : value;
  if (!Array.isArray(rows) || rows.length !== 2) throw new Error('judge must return two answer arrays');
  const parsed = rows.map((side: unknown, index: number) => {
    if (!Array.isArray(side) || side.length !== points.length) throw new Error('judge must return one judgment per point');
    return side.map((entry: unknown): RoundPoint => {
      if (!entry || typeof entry !== 'object') throw new Error('invalid point judgment');
      const { status, quote } = entry as Record<string, unknown>;
      if (status !== 'found' && status !== 'not found' && status !== 'wrong') throw new Error('invalid point status');
      if (status === 'not found') return { status };
      // Unsupported quotations are never credited, including false-claim penalties.
      if (typeof quote !== 'string' || !quote.trim() || !answers[index]!.includes(quote)) return { status: 'not found' };
      return { status, quote };
    });
  });
  const raw = envelope?.falseClaims;
  if (raw !== undefined && (!Array.isArray(raw) || raw.length !== 2 || raw.some(x => !Array.isArray(x)))) throw new Error('invalid false claims');
  const claims = [0, 1].map(i => ((raw as unknown[][] | undefined)?.[i] ?? []).filter((c): c is { sentence: string; reason: string } => !!c && typeof c === 'object' && typeof (c as any).sentence === 'string' && !!(c as any).sentence.trim() && answers[i]!.includes((c as any).sentence) && typeof (c as any).reason === 'string' && !!(c as any).reason.trim()));
  return { points: parsed, claims };
}

/** Judge each point in both orders. An unsupported quote earns no credit. */
export async function judgeBlind(input: { question: string; facts: string; points: readonly string[]; answers: readonly [string, string] }, judge: Judge, signal: AbortSignal): Promise<[BlindResult, BlindResult]> {
  const run = async (answers: readonly [string, string]) => {
    const prompt = `Evaluate each answer independently against each point using the facts. Do not use answer length. Return JSON only: an array of two arrays, each containing one object per point in order. Each object has status "found", "not found", or "wrong"; found and wrong require an exact nonempty quote from that answer. Return an object {"points": the two arrays, "falseClaims": two arrays of {"sentence": exact quote, "reason": explanation}} to report false claims outside the rubric. An assertion about a person's preference not supported by the given facts is a false claim, even if it is plausible.\n${JSON.stringify({ question: input.question, facts: input.facts, points: input.points, answers })}`;
    return parseRound(await judge(prompt, signal), answers, input.points);
  };
  const first = await run(input.answers);
  const second = await run([input.answers[1], input.answers[0]]);
  return [0, 1].map(index => {
    const points = first.points[index]!.map((point, p): PointJudgment => {
      const other = second.points[1 - index]![p]!;
      return point.status === other.status ? point : { status: 'not sure' };
    });
    const falseClaims = first.claims[index]!.filter(c => second.claims[1 - index]!.some(other => other.sentence === c.sentence));
    return { points, found: points.filter(p => p.status === 'found').length, wrong: points.filter(p => p.status === 'wrong').length, falseClaims };
  }) as [BlindResult, BlindResult];
}

/** Strip explicit provenance rather than asking the judge to ignore it. */
export function neutralizeAnswer(text: string, memberNames: readonly string[]): string {
  let value = text.normalize('NFC');
  // Discard whole sentences that describe production instead of the answer.
  value = value.split(/(?<=[.!?])\s+|\n+/u).filter(sentence =>
    !/\b(?:we|our|ours|team|members?|agents?|colleagues?|discussed|consensus|panel|group|collaborat\w*|multiple perspectives|both sides|as an ai|alone|single agent)\b/iu.test(sentence)
  ).join(' ');
  for (const name of memberNames) {
    if (!name.trim()) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    value = value.replace(new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])\\s*:?\\s*`, 'giu'), '$1');
  }
  return value.replace(/\s+/gu, ' ').trim();
}
