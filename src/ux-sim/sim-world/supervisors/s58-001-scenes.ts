import raw from '../../../../graphs/policies/compute-grant.yaml';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { runVideoSeat } from '../simkit/atelier-grant-higgsfield-video.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ids = ['higgsfield-seat-cap-configurable-budget', 'higgsfield-policy-duration-15'];

async function seatCap(): Promise<SimWorldScenarioOutcome> {
  const result = await runVideoSeat(false);
  if (!result.video || result.second !== 'seat-cap-reached' || result.secondCalls !== 0 || result.holds !== 1) {
    return { ok: false, reason: 'A second video was not refused by the job cap', diff: JSON.stringify(result) };
  }
  return { ok: true };
}

async function duration(): Promise<SimWorldScenarioOutcome> {
  const allowed = parseGrantPolicy(raw).jobs['image-to-video-higgsfield']?.durations;
  const provider = loadHiggsfieldPolicy().seatVideo.durations;
  const result = await runVideoSeat(false, 15);
  if (!provider.includes(15) || !allowed || allowed.includes(15) || allowed.join(',') !== '4,5,10' ||
      result.failure !== 'run-failed' || result.detail !== 'unsupported-input' || result.calls.length !== 0 ||
      result.committed !== 0 || !result.ledger.some(row => row.kind === 'release')) {
    return { ok: false, reason: 'The grant duration contract or relay refusal changed', diff: JSON.stringify({ allowed, provider, result }) };
  }
  return { ok: true };
}

const runs = [seatCap, duration];
export const simWorldScenarios: SimWorldScenario[] = [
  ...ids.map((id, i) => ({ id, title: id, run: runs[i]! })),
  { id: 'S58-001-SCENES', title: 'Repaired finding scenes', async run() {
    for (const run of runs) { const result = await run(); if (!result.ok) return result; }
    return { ok: true };
  } },
];
