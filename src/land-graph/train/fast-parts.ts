// TRAIN-GATES-WITHOUT-TYPES (12-23): the fast check of a train in two shards side by side — the gates (focused tests, build smoke, fast
// ratchets) and the types. A full type check needs far more memory; without a host for it none of the four used to be measured.
import type { CheckResult, ShardResult } from './body.js';

export interface FastPartsIo {
  gates(): Promise<ShardResult>;
  types(left: { excluded: ReadonlySet<string>; timeoutMs: number }): Promise<ShardResult>;
  now(): number;
}

const none = (r: ShardResult) => r.verdict !== 'green' && r.verdict !== 'red';

/** A red of either is a red. The gates without a result are a check without a result. Types without a result after a second host leave a
 *  green that names them (`unmeasured`): the train body decides whether that may land. Both tries of the types share one wall. */
export async function fastParts(io: FastPartsIo, excluded: ReadonlySet<string>, timeoutMs: number, signal?: AbortSignal): Promise<CheckResult> {
  const from = io.now();
  const typed = async () => {
    const first = await io.types({ excluded, timeoutMs }), left = timeoutMs - (io.now() - from);
    if (!none(first) || !first.measuredHost || left <= 0 || signal?.aborted) return first;
    return io.types({ excluded: new Set([...excluded, first.measuredHost]), timeoutMs: left });
  };
  const [gates, types] = await Promise.all([io.gates(), typed()]);
  const red = [gates, types].filter(r => r.verdict === 'red');
  if (red.length === 2) return { ...gates, verdict: 'red', detail: `${gates.detail} · ${types.detail}`, signature: JSON.stringify(red.map(r => JSON.parse(r.signature!) as unknown)),
    failingTests: [...new Set(red.flatMap(r => r.failingTests ?? []))], failingFiles: [...new Set(red.flatMap(r => r.failingFiles ?? []))],
    infra: red.every(r => r.infra) };
  if (red.length) return { ...red[0]!, verdict: 'red', ...(gates.verdict === 'red' ? {} : none(gates) ? { unmeasured: gates.detail } : {}) };
  if (none(gates)) return { ...gates, verdict: 'unmeasured' };
  return none(types) ? { ...gates, verdict: 'green', detail: `${gates.detail} · types not measured: ${types.detail}`, unmeasured: `types: ${types.detail}` }
    : { ...gates, verdict: 'green', detail: `${gates.detail} · ${types.detail}` };
}

/** DESK-GREEN-LANDS-ALONE: the desk's check runs what the hand line asks of a PR (its tests and those that import it, the fixed rules, isolation, the
 *  public copy). One PR with such a GREEN, young enough, needs no shard: on 12-24 all 20 checks of the system measured everything once more and nine of
 *  them came back without a result, while the hand line landed 66 PRs on that same GREEN. What the shards add is named, for the checks after landing. */
export function deskAlone(stage: CheckResult, cars: number, now: number, youngMs = 0): CheckResult | null {
  const { greenAt = 0, overRatchet, ...result } = stage;
  if (stage.verdict !== 'green' || cars !== 1 || overRatchet?.length || !(youngMs > 0) || !(now - greenAt <= youngMs)) return null;
  return { ...result, unmeasured: 'types and build: left to the checks after landing' };
}

/** A ride took a GREEN from before a ratchet main gained (TRAIN-WAKES-WHILE-IT-PICKS). Its word stands only when the gates ran, whatever the
 *  types said: a type error main has too makes the ride red and the body lets that pass. Otherwise the desk measures the new ratchet first. */
export function withRatchets(result: CheckResult, gates: string | undefined, atDesk?: () => CheckResult): CheckResult {
  if (!atDesk || gates === 'green' || gates === 'red') return result;
  const desk = atDesk();
  return desk.verdict === 'green' ? result : desk;
}
