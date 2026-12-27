// BRAIN-SHARE-BEFORE-FULL — two ways the fleet stood without a brain on 12-25. Shipped policy, literal rows and the refusal text of that evening.
import { readFileSync } from 'node:fs';
import { brainFor, classifyBrainError, holdOf, type BrainCandidate, type DoorFacts } from '../../../kit/brain-door/door.js';
import { foldBrainFacts, type BrainFact } from '../../../kit/brain-door/ledger.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import type { SimWorldScenario } from '../types.js';

const gemini: BrainCandidate = { id: 'gemini', provider: 'agy', family: 'gemini', accounts: [], pool: 'Gemini Models', billing: 'subscription', model: 'g', signin: null, probed: true };
const fourth: BrainCandidate = { id: 'fourth', provider: 'codex', family: 'gpt', accounts: ['fourth'], billing: 'subscription', model: 'terra', signin: null, probed: true };

/** Twenty new goals one after another: how many of them each brain gets with its five-hour window this full (null = not told). */
function twenty(shortPercent: number | null, candidates = [gemini, fourth], start: Record<string, number> = {}, role = 'implement'): Record<string, number> {
  const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!, nowMs = Date.now(), inBody = { ...start }, got: Record<string, number> = {};
  const facts: DoorFacts = { book: new Map(), curvePolicy: null, caps: {}, defaultCapPct: 95, pace: {}, usage: [
    { provider: 'agy', account: 'Gemini Models', usedPercent: 58, status: 'ok', ...(shortPercent === null ? {} : { shortPercent }) }, { provider: 'codex', account: 'fourth', usedPercent: 16, status: 'ok' }] };
  for (let i = 0; i < 20; i++) {
    const r = brainFor({ role, host: 'h', candidates, nowMs, inBody, admit: () => null }, facts, policy);
    if (!r.ok) continue;
    got[r.id] = (got[r.id] ?? 0) + 1; for (const k of [r.provider, `${r.provider}@h`]) inBody[k] = (inBody[k] ?? 0) + 1;
  }
  return got;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-SHARE-BEFORE-FULL',
  title: 'A brain whose five-hour window fills up shares new work, and one server that cannot read closes no account',
  async run({ recorder }) {
    const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!;
    const kind = (why: string) => classifyBrainError(`brain supply: no brain supplied for code (fleet-batch@spot-1): Codex account refused: default — ${why}`, policy, new Date()).class;
    const seen = {
      low: twenty(69), high: twenty(70), afterAllGemini: twenty(80, undefined, { agy: 12, 'agy@h': 12 }), alone: twenty(90, [gemini]), untold: twenty(null), shortWork: twenty(90, undefined, {}, 'review'),
      serverUnread: kind('override by OP until 2027-01-05 («no credits») — subscription room unknown on this host'), hqUnread: kind("this account may bill paid credits and this host has not read HQ's decision"),
      banned: kind('override by OP until 2027-01-05 («no credits»)'),
    };
    recorder.event('brain.share-before-full', seen);
    const want = { low: { gemini: 20 }, high: { gemini: 10, fourth: 10 }, afterAllGemini: { fourth: 16, gemini: 4 }, alone: { gemini: 20 }, untold: { gemini: 20 }, shortWork: { gemini: 20 },
      serverUnread: 'unknown', hqUnread: 'unknown', banned: 'policy' };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'New work was not shared as the window filled up, or one server closed an account for all', diff: JSON.stringify({ seen, want }) };
  },
}, {
  id: 'TOO-MANY-AT-ONCE-IS-NOT-USED-UP',
  title: 'An account that answers «too many at once» rests for minutes, and one that is used up rests until its window has room',
  async run({ recorder }) {
    const policy = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')).policy!, now = Date.now();
    /** what the fleet writes when a body ends on these words, and how long the account then stays shut for another server */
    const shut = (error: string): { class: string; after: Record<number, boolean> } => {
      const kind = classifyBrainError(error, policy, new Date(now));
      const book = foldBrainFacts([{ at: new Date(now).toISOString(), host: 'spot-1', provider: 'codex', account: 'fourth', fact: 'fail', class: kind.class, error, ...(kind.resetAt ? { resetAt: kind.resetAt } : {}) } as BrainFact]);
      return { class: kind.class, after: Object.fromEntries([1, 6, 59, 61].map(min => [min, holdOf(book, policy, 'spot-2', 'codex', 'fourth', now + min * 60_000) !== null])) };
    };
    const said = 'Codex API 429: {"detail":"Rate limit exceeded","error":{"code":"route_rate_limit_exceeded","message":"Rate limit exceeded"}}';
    const seen = {
      many: shut(said), inReport: shut(`brain-call-failed: ${said}`),
      usedUp: shut('Codex API 429: {"error":{"type":"usage_limit_reached","message":"The usage limit has been reached"}}'),
      plainLimit: shut('429 rate limit exceeded'),
    };
    recorder.event('brain.too-many-at-once', seen);
    const short = { class: 'overload', after: { 1: true, 6: false, 59: false, 61: false } }, long = { class: 'quota', after: { 1: true, 6: true, 59: true, 61: false } };
    const want = { many: short, inReport: short, usedUp: long, plainLimit: long };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'A moment of too many turns shut an account like a spent window', diff: JSON.stringify({ seen, want }) };
  },
}];
