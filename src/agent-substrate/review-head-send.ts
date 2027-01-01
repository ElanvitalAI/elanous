// REVIEW-HEAD-GOES-ALONG: the process that puts one PR head on one server (started by review-head-road.ts, never imported).
import { bring, bringCommit } from '../kit/git-bring/index.js';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { gitIn, liveSeedRepair } from '../kit/fleet-conductor/light-repair.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { givenHeadNow, type Ask, type GaveHead } from './review-head-road.js';

const OID = /^[0-9a-f]{40}$/u;

async function give(ask: Ask): Promise<GaveHead> {
  const no = (at: 'host' | 'head', why: string): GaveHead => ({ ok: false, at, why });
  let v: Record<string, unknown>;
  try { v = ((JSON.parse(ask.view) as { view?: Record<string, unknown> }).view) ?? {}; } catch { v = {}; }
  const head = String(v.headRefOid ?? '').toLowerCase(), baseRefOid = String(v.baseRefOid ?? '').toLowerCase();
  if (!OID.test(head) || !OID.test(baseRefOid)) return no('head', `headquarters has no facts of PR ${ask.pr}`);
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, ship: { ...shipped.ship, ...(ask.gitSsh ? { gitSsh: ask.gitSsh } : {}) }, placement: { ...shipped.placement, remoteRepo: ask.repo } };
  const cwd = ask.cwd ?? policy.ship.cwd.replace('{seatState}', process.env.ELANOUS_SEAT_STATE ?? seatStateRoot());
  const limit = policy.ship.timeoutSec * 1000, git = gitIn(policy, cwd), merged = v.state === 'MERGED';
  let source: { remote: string; branch: string } | undefined;
  if (!merged) {
    const owner = (v.headRepositoryOwner as { login?: unknown } | null)?.login, repo = (v.headRepository as { name?: unknown } | null)?.name, branch = v.headRefName;
    if (typeof owner !== 'string' || !owner || typeof repo !== 'string' || !repo || typeof branch !== 'string' || !branch) return no('head', `the source branch of PR ${ask.pr} is not known`);
    let origin: string;
    try { origin = new URL(String(v.url)).origin; } catch { return no('head', `PR ${ask.pr} has no address`); }
    source = { remote: `${origin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`, branch };
    if (await givenHeadNow({ pr: ask.pr, head, base: head, baseRefOid, ...source }) !== 'stands') return no('head', `the branch of PR ${ask.pr} does not stand at ${head.slice(0, 12)}, or could not be read`);
  }
  for (const oid of new Set([head, baseRefOid])) if (!bringCommit(cwd, policy.ship.remote, oid, limit)) return no('head', `headquarters could not get ${oid.slice(0, 12)} of PR ${ask.pr}`);
  // liveSeedRepair measures from this ref; an old one would leave main's own changes in the PR.
  if (!bring(cwd, policy.ship.remote, [`+refs/heads/${policy.ship.base}:refs/fleet-repair/main`], limit)?.size) return no('head', 'headquarters could not read main');
  const send = (oid: string) => liveSeedRepair(ask.host, { pr: ask.pr, branch: String(v.headRefName ?? ''), head: oid }, policy, cwd);
  const sent = send(head);
  if (!sent.ok) return no('host', sent.detail);
  const landed = merged ? String((v.mergeCommit as { oid?: unknown } | null)?.oid ?? '') : '';
  if (OID.test(landed)) { const s = send(landed); if (!s.ok) return no('host', s.detail); }
  const left = merged || v.baseRefName !== policy.ship.base ? git('merge-base', baseRefOid, head) : { ok: true, out: sent.base };
  if (!left.ok || !OID.test(left.out)) return no('head', `where PR ${ask.pr} left ${String(v.baseRefName)} is not known`);
  return { ok: true, given: { pr: ask.pr, head, base: left.out, baseRefOid, ...source } };
}

let said: GaveHead;
try { said = await give(JSON.parse(await Bun.stdin.text()) as Ask); } catch (e) { said = { ok: false, at: 'host', why: `the head was not sent: ${String(e).slice(0, 200)}` }; }
console.log(JSON.stringify(said));
process.exit(0);
