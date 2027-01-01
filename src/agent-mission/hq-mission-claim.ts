// Admission at HQ when a mission is launched. Like the worker's own claim (llm/brain-relay/mission-claim.ts) it lives while the worker says so.
import { missionClaimTimes, openClaims, takeClaim } from '../llm/brain-relay/mission-claim.js';
import { relayUrlHere } from '../llm/brain-relay/serve-facts.js';
import { keyFromCacheOrEnv } from '../config.js';

export { missionClaimTimes };
export const HQ_MISSION_CLAIM_PATH = '/v1/brain/relay/mission-claim';
type Claim = { action: 'claim' | 'release'; goal: string; branch: string; missionId: string; /** the worker says again that it lives */ renew?: true };

export function hqMissionClaim(path: string, peer: string, body: Record<string, unknown>,
  now = Date.now(), silentMs = missionClaimTimes().silentMs): { ok: boolean; active?: string } {
  const { action, goal, branch, missionId } = body;
  if ((action !== 'claim' && action !== 'release') || typeof goal !== 'string' || !goal.trim() || goal.length > 512 ||
      typeof branch !== 'string' || !branch.trim() || branch.length > 512 ||
      typeof missionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(missionId)) throw new Error('invalid mission claim');
  const db = openClaims(path, 'claims', 'goal TEXT NOT NULL, branch TEXT NOT NULL, mission TEXT NOT NULL, peer TEXT NOT NULL');
  try {
    if (action === 'release') {
      db.query('DELETE FROM claims WHERE goal=? AND branch=? AND mission=? AND peer=?').run(goal, branch, missionId, peer);
      return { ok: true };
    }
    if (takeClaim(db, 'claims', goal, branch, { mission: missionId, peer }, now, silentMs)) return { ok: true };
    const active = db.query('SELECT mission FROM claims WHERE goal=? AND branch=?').get(goal, branch) as { mission: string } | null;
    if (!active) throw new Error('the claim was given back in this moment'); // the caller hears «no answer» and goes on
    return { ok: false, active: active.mission };
  } finally { db.close(); }
}

export async function requestHqMissionClaim(claim: Claim): Promise<{ ok: boolean; active?: string }> {
  const url = relayUrlHere();
  const token = keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
  if (!url || !token) throw new Error('HQ mission admission requires the relay URL and token');
  const endpoint = new URL(HQ_MISSION_CLAIM_PATH, url);
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('Invalid HQ relay URL');
  const response = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...claim, capsule: claim.missionId }), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`HQ mission admission failed (${response.status})`);
  const result = await response.json() as { ok?: unknown; active?: unknown };
  if (typeof result.ok !== 'boolean' || (!result.ok && typeof result.active !== 'string')) throw new Error('HQ mission admission returned an invalid response');
  return { ok: result.ok, ...(typeof result.active === 'string' ? { active: result.active } : {}) };
}
