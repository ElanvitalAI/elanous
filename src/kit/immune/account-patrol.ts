import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { PulseDeps } from '../../guardian-agent/pulse.js';
import type { CodexAccountUsageRow } from '../../secret/codex-account-pick.js';
import {
  decideAccountSelfCheck,
  detectNoChangeTerminationSpike,
  type HostAccountReading,
} from '../resource-facts/llm-account-self-check.js';
import type { ActRow, WorldInput, WorldRowsPolicy } from '../res-organs/world-rows.js';
import { healthiestAccount } from '../res-organs/world-rows.js';
import { recallForSignature } from './memory-ledger.js';
import { replayVerifier } from './vaccine.js';
import { checkTreatment } from './treg.js';

const antigen = 'hand.llm-account-exhausted';
const action = 'account-lease';

// Only the provider supported by the deployed OAuth door can be switched.
export function spentLeases(input: WorldInput, policy: WorldRowsPolicy) {
  const a = input.accounts;
  if (!('leases' in a)) return [];
  const argv = policy.doors[action]?.steps[0]?.argv;
  const index = argv?.indexOf('oauth-lease') ?? -1;
  return a.leases.filter(l => index >= 0 && l.provider === argv?.[index + 1] &&
    a.usage.some(u => u.provider === l.provider && u.account === l.account && u.usedPct !== null && u.usedPct >= policy.accountHighPct));
}

// The detached door reports completion separately. A successful spawn is never a recovery time.
export function accountReceipt(target: string, detectedAt: string, at: string, ok: boolean): ActRow {
  const elapsed = Date.parse(at) - Date.parse(detectedAt);
  return { action, target, at, ok, via: 'auto',
    line: `[door] ${antigen} detectedAt=${detectedAt} memory=hit llm=0 treatment=${action} mttrMs=${ok ? Math.max(0, elapsed) : 'unresolved'}` };
}

export function patrolAccounts(d: PulseDeps, input: WorldInput, policy: WorldRowsPolicy, acts: readonly ActRow[] | undefined) {
  const handled = new Set<string>();
  const incidents: string[] = [];
  const lines: string[] = [];
  const now = d.now.getTime();
  const at = d.now.toISOString();
  const windowMs = policy.outcomeAfterMin * 60_000;
  const recent = (acts ?? []).filter(a => a.action === action && now - Date.parse(a.at) < windowMs);
  function signal(target: string, reason: string, key = at.slice(0, 13)) {
    const message = `${antigen} on ${target}: ${reason}`;
    incidents.push(message);
    try { d.post(`guardian-fuel-dry:${target}:${key}`, 'OP', message); } catch { /* the incident remains visible on the facet */ }
  }
  for (const row of recent) {
    if (!row.ok && row.line.startsWith(`[door] ${antigen} `)) signal(row.target, 'Replacement failed', row.at);
  }
  const a = input.accounts;
  if (!('leases' in a)) return { handled, incidents, lines };
  const codexRows: CodexAccountUsageRow[] = a.usage
    .filter(u => u.provider === 'codex')
    .map(u => ({
      account: u.account,
      status: u.usedPct === null ? { kind: 'unknown' } : { kind: 'subscription', weeklyUsedPercent: u.usedPct },
    }));
  let attempts = 0;
  function dispatchReplacement(target: string, fromAccount: string, toAccount: string) {
    if (!acts) { signal(target, 'Lease history unavailable'); return; }
    const hit = recallForSignature({ zone: 'hand', antigen: 'llm-account-exhausted', cause: 'spent', target }, d.stateRoot, now);
    if (hit.kind !== 'hit' || hit.row.body.grade !== 'auto' || hit.row.body.treatment.action !== action ||
        !replayVerifier()(hit.row.body.simReplaySha ?? '')) {
      signal(target, hit.kind === 'hit' ? `Unapproved memory (${hit.row.body.grade})` : 'Missing replay memory');
      return;
    }
    const prior = recent.filter(r => !r.line.startsWith('[door]'));
    const verdict = checkTreatment({ ...hit.row.body.treatment, target, grade: 'auto' }, {
      policy: parse(readFileSync(new URL('../../../graphs/policies/immune.yaml', import.meta.url), 'utf8')),
      owner: 'GUARDIAN', target: { id: target, classes: ['account-lease'] }, action: { id: action, destructive: false },
      priorInWindow: prior, priorInTick: attempts,
    });
    if (!verdict.allow) { signal(target, verdict.reason); return; }
    if (prior.some(r => r.target === target)) { lines.push(`${antigen} ${target} awaiting lease verification`); return; }
    attempts++;
    const result = d.worldAct?.(action, target, antigen, { account: toAccount, detectedAt: at });
    const line = `${antigen} detectedAt=${at} memory=hit llm=0 treatment=${action} ${target} ${fromAccount} -> ${toAccount}`;
    lines.push(line);
    d.worldLedger?.().append({ action, target, at, ok: !!result?.ok, via: 'auto', line });
    if (!result?.ok) signal(target, 'Replacement dispatch failed');
  }
  for (const lease of spentLeases(input, policy)) {
    const target = lease.host;
    if (handled.has(target)) continue;
    handled.add(target);
    try {
      if (!acts) { signal(target, 'Lease history unavailable'); continue; }
      const age = now - Date.parse(a.usageAt);
      if (!(age >= 0 && age <= policy.deskMaxAgeMin * 60_000 && Date.parse(lease.expiresAt) > now)) {
        signal(target, 'Stale usage or expired lease');
        continue;
      }
      const best = healthiestAccount(a.usage, lease.provider, policy.accountSwitchMaxPct, lease.account);
      if (!best?.account || !(best.usedPct! >= 0)) {
        const usedPct = a.usage.find(u => u.provider === lease.provider && u.account === lease.account)?.usedPct ?? null;
        const selfCheck = decideAccountSelfCheck(
          { host: target, provider: lease.provider, account: lease.account, usedPercent: usedPct, leased: true },
          codexRows,
        );
        if (selfCheck?.action.kind === 'switch') {
          lines.push(`${antigen} ${target} ${selfCheck.reason}`);
          signal(target, selfCheck.reason);
        } else {
          signal(target, 'No healthy alternate account');
        }
        continue;
      }
      dispatchReplacement(target, lease.account, best.account);
    } catch { signal(target, 'Could not verify or dispatch replacement'); }
  }
  for (const reading of a.readings ?? ([] as readonly HostAccountReading[])) {
    const target = reading.host;
    if (handled.has(target)) continue;
    const selfCheck = decideAccountSelfCheck(reading, codexRows);
    if (!selfCheck) continue;
    handled.add(target);
    try {
      if (!acts) { signal(target, 'Lease history unavailable'); continue; }
      const age = now - Date.parse(a.usageAt);
      if (!(age >= 0 && age <= policy.deskMaxAgeMin * 60_000)) {
        signal(target, 'Stale usage or expired lease');
        continue;
      }
      if (selfCheck.action.kind === 'switch') {
        lines.push(`${antigen} ${target} ${selfCheck.reason}`);
        signal(target, selfCheck.reason);
        continue;
      }
      dispatchReplacement(target, reading.account, selfCheck.action.to);
    } catch { signal(target, 'Could not verify or dispatch replacement'); }
  }
  if (input.capsuleTerminations?.length) {
    const spike = detectNoChangeTerminationSpike(input.capsuleTerminations, now, {
      windowMin: policy.outcomeAfterMin, minCount: 3, baselineCount: 1, spikeRatio: 3,
    });
    if (spike.spike) {
      lines.push(`${antigen} spike: ${spike.reason}`);
      incidents.push(`${antigen}: ${spike.reason}`);
      try { d.post(`guardian-capsule-no-change-spike:${at.slice(0, 13)}`, 'OP', `${antigen}: ${spike.reason}`); } catch { /* */ }
    }
  }
  return { handled, incidents, lines };
}
