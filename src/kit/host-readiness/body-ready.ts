// READY-BY-BODY — can this host finish this kind of work, not just «is it up»?
// S: 12-22 a fixed worker without a GitHub login, and a host whose agy was never measured, were both counted as free seats.
// C: the sweep had recorded the first and the brain ledger simply had no row for the second; no reader asked for either.
// Q: which bodies can this host take now, and what closes the others?
// A: one rule per body (resource-readiness.yaml bodies): fresh capabilities ⊕ one brain ⊕ one way to deliver. Spot and fixed alike.
//    A closed capability closes only the bodies that need it. Measured-and-failed closes; never-measured keeps a host that was already
//    registered when the rule arrived open and says so, while a host registered later must pass first.
import type { StatusRow } from '../brain-door/live.js';
import type { HostFact } from '../resource-facts/types.js';
import { capabilityView } from './capability.js';
import { missingCapabilities, type ReadinessContract } from './contract.js';

export type BrainRow = Pick<StatusRow, 'host' | 'provider' | 'account' | 'factAccount' | 'signedIn' | 'signinAt' | 'lastOkAt' | 'lastFail' | 'hold'>;
/** The brain ledger as one reader saw it. Ages come from brain-door.yaml facts. */
export interface BrainEvidence { readonly rows: readonly BrainRow[]; readonly maxAgeS: number; readonly skewS: number }
/** answered = it did real work lately · signed-in = login only (after the login grace one measured failure closes it) ·
 *  unmeasured = nobody has asked it · closed = asked, and not usable. `at` = its newest measurement, whatever that said. */
export interface BrainState { readonly state: 'answered' | 'signed-in' | 'unmeasured' | 'closed'; readonly why: string; readonly at: string | null }
export interface BodyView {
  readonly body: string; readonly open: boolean;
  readonly ship: string | null;
  /** open without proof: a login that has not answered, or an item in `unmeasured` */
  readonly provisional: boolean;
  /** what this body needs that nobody has measured on this host yet */
  readonly unmeasured: readonly string[];
  readonly brains: Readonly<Record<string, BrainState>>;
  readonly missing: readonly string[];
  readonly why: string;
}

/** Pure: one provider on one host. From `loginEndsMs` a login passes only while no answer measured since then has failed. */
export function brainState(e: BrainEvidence, host: string, provider: string, never: readonly string[], nowMs: number, loginEndsMs = Infinity, lateS = 0): BrainState {
  const fresh = (at: string | null): boolean => {
    const age = (nowMs - Date.parse(at ?? '')) / 1000;
    return age >= -e.skewS && age <= e.maxAgeS;
  };
  // A host-wide login may be the account that must not be used, so it proves nothing where one is excluded.
  const known = e.rows.filter(r => r.host === host && r.provider === provider && r.factAccount === r.account
    && (r.hold || r.signedIn !== null || r.lastOkAt || r.lastFail));
  const at = known.flatMap(r => [r.signinAt, r.lastOkAt, r.lastFail?.at ?? null]).filter((t): t is string => !!t).sort().at(-1) ?? null;
  const lastFail = known.map(r => r.lastFail).filter(x => !!x).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  const say = (state: BrainState['state'], why: string): BrainState => ({ state, at, why: state === 'closed' && lastFail ? `${why} (last failure ${lastFail.class} ${lastFail.at})` : why });
  const rows = known.filter(r => !never.includes(r.account) && !(never.length && r.account === '*'));
  const usable = rows.filter(r => !r.hold);
  if (usable.some(r => fresh(r.lastOkAt))) return say('answered', 'answered lately');
  const logins = usable.filter(r => r.signedIn === true && fresh(r.signinAt));
  const failed = (r: BrainRow): boolean => nowMs >= loginEndsMs && Date.parse(r.lastFail?.at ?? '') >= loginEndsMs;
  if (logins.some(r => !failed(r))) return say('signed-in', 'signed in, no recent answer');
  if (logins.length) return say('closed', 'asked after the login-only grace, no answer');
  // The check itself runs late (12-22: every 60 to 107 minutes, not 15). A good last answer still counts for a while, unless something failed since.
  const seen = usable.flatMap(r => [r.signedIn === true ? r.signinAt : null, r.lastOkAt]).filter((t): t is string => !!t).sort().at(-1);
  const age = (nowMs - Date.parse(seen ?? '')) / 1000;
  if (seen && age > e.maxAgeS && age <= e.maxAgeS + lateS && !((lastFail?.at ?? '') > seen) && !usable.some(r => r.signedIn === false && (r.signinAt ?? '') > seen))
    return say('signed-in', `check overdue, last good ${Math.round(age / 60)}m ago`);
  if (rows.length) return say('closed', rows.find(r => r.hold)?.hold ?? 'evidence is stale');
  return known.some(r => r.account !== '*') ? say('closed', 'no usable account named')
    : say('unmeasured', known.length ? 'host-wide login, account unknown' : 'never measured');
}

/** Pure: may `f` take one `body` now, how would it deliver, and what closes it. */
export function bodyReady(f: HostFact, body: string, brains: BrainEvidence, nowMs: number, contract: ReadinessContract | null | undefined): BodyView {
  const rule = contract?.bodies?.kinds.get(body);
  if (!contract || !rule) return { body, open: false, ship: null, provisional: false, unmeasured: [], brains: {}, missing: [], why: `no readiness rule for ${body}` };
  const rules = contract.bodies!;
  const view = capabilityView(f, nowMs, contract);
  const asked = view.meta.capability;
  // Only a host that was already registered keeps its seat unmeasured, and only while the sweep itself is fresh.
  const tolerated = view.meta.readinessFresh && Date.parse(f.registeredAt ?? '') < rules.unmeasuredPassesBeforeMs;
  // A busy host misses a sweep now and then: its last pass still counts for a while, but is named as late.
  const late = Object.entries(asked).filter(([id, m]) => {
    const maxAge = contract.capabilityAge?.get(id);
    return !!m && m.ok && !m.fresh && m.last_pass === m.at && maxAge !== undefined && m.age_s >= 0 && m.age_s <= maxAge + rules.missedSweepS;
  }).map(([id]) => id);
  const lacks = (ids: readonly string[]) => missingCapabilities(ids, [...view.capabilities, ...late], view.tier === 'spot', contract);
  const named = (id: string) => asked[id]?.ok ? `${id} (last pass ${Math.round(asked[id]!.age_s / 60)}m ago)` : id;
  const failed = (ids: readonly string[]) => lacks(ids).filter(id => !tolerated || asked[id]);
  const missing = failed(rule.requires);
  const states: Record<string, BrainState> = Object.fromEntries(rule.brains.map(p =>
    [p, brainState(brains, f.host, p, rules.neverAccounts[p] ?? [], nowMs, rules.signedInPassesUntilMs, rules.missedBrainCheckS)]));
  if (rule.relay) {
    const at = asked[rule.relay]?.at ?? null;
    states.relay = !lacks([rule.relay]).length ? { state: 'signed-in', at, why: 'relay reachable, no recent answer' }
      : at ? { state: 'closed', at, why: 'relay status failed or stale' } : { state: 'unmeasured', at, why: 'never measured' };
  }
  const has = (state: BrainState['state']) => Object.values(states).some(s => s.state === state);
  // One brain that was asked and failed is evidence: the brains nobody asked cannot vouch for the host any more.
  const unasked = !Object.values(states).some(s => s.state !== 'unmeasured');
  const thinks = has('answered') || has('signed-in') || (unasked && tolerated);
  const paths = Object.entries(rule.ship);
  const path = paths.find(([, ids]) => !lacks(ids).length) ?? paths.find(([, ids]) => !failed(ids).length);
  const why = [
    missing.length ? `missing ${missing.map(named).join('+')}` : null,
    thinks ? null : `no brain (${Object.entries(states).map(([p, s]) => `${p}: ${s.why}`).join(' · ')})`,
    path ? null : `no delivery path (${paths.map(([k, ids]) => `${k} lacks ${failed(ids).map(named).join('+')}`).join(' · ')})`,
  ].filter(Boolean).join(' · ');
  const unmeasured = [...lacks(rule.requires).filter(id => !missing.includes(id)), ...(unasked ? ['brains'] : []), ...(path ? lacks(path[1]) : [])];
  const overdue = late.filter(id => rule.requires.includes(id) || path?.[1].includes(id));
  return { body, open: !why, ship: path?.[0] ?? null, provisional: !why && (!has('answered') || unmeasured.length > 0), unmeasured, brains: states, missing,
    why: why || `ships ${path![0]}${unmeasured.length ? ` · not measured yet: ${unmeasured.join('+')}` : ''}${overdue.length ? ` · check overdue: ${overdue.join('+')}` : ''}${has('answered') || unasked ? '' : ' · login only'}` };
}

/** Pure: hosts whose only brain is a login that has not answered, from bodies.grace_notice_h before that stops being enough. */
export function graceNotices(hosts: readonly HostFact[], brains: BrainEvidence, nowMs: number, contract: ReadinessContract | null | undefined): { host: string; bodies: string[] }[] {
  const rules = contract?.bodies;
  if (!rules || nowMs < rules.signedInPassesUntilMs - rules.graceNoticeH * 3_600_000) return [];
  return hosts.flatMap(f => {
    const bodies = [...rules.kinds.keys()].filter(b => {
      const v = bodyReady(f, b, brains, nowMs, contract);
      const states = Object.values(v.brains).map(s => s.state);
      return v.open && states.includes('signed-in') && !states.includes('answered');
    });
    return bodies.length ? [{ host: f.host, bodies }] : [];
  });
}

/** What a reader needs to see why a body closed or opened: every brain that was asked, when, and what it said. */
export function bodyTransition(host: string, was: boolean | undefined, v: BodyView): Record<string, unknown> | null {
  if (was === v.open || (was === undefined && v.open)) return null;
  return { host, body: v.body, open: v.open, ship: v.ship, missing: v.missing, unmeasured: v.unmeasured, why: v.why,
    brains: Object.entries(v.brains).map(([brain, s]) => ({ brain, state: s.state, at: s.at, why: s.why })) };
}

let cached: { at: number; evidence: BrainEvidence } | null = null;
/** The live brain ledger, re-read at most every brain-door.yaml facts.refresh_sec. Unreadable = no evidence = closed. */
export function liveBrainEvidence(nowMs = Date.now()): BrainEvidence {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const door = (require('../brain-door/live.js') as typeof import('../brain-door/live.js')).liveBrainDoor();
  const { policy } = door.policy();
  if (!policy) return { rows: [], maxAgeS: 0, skewS: 0 };
  if (!cached || nowMs - cached.at >= policy.refreshSec * 1000)
    cached = { at: nowMs, evidence: { rows: door.status(), maxAgeS: policy.staleAfterMin * 60, skewS: policy.clockSkewSec ?? 0 } };
  return cached.evidence;
}
