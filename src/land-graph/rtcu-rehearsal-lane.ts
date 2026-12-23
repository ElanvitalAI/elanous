import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { archFromTags, eligibleWinHosts, runScenario } from './win-scenario-runner.js';

type Input = Parameters<typeof runScenario>[0];
type Round = Awaited<ReturnType<typeof runScenario>>;

export function rehearsalPolicy() {
  const p = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/rtcu-rehearsal-lane.yaml'), 'utf8'));
  if (!Number.isSafeInteger(p.rounds) || !Array.isArray(p.required_tags) || !p.required_tags.length
    || !p.required_tags.every((t: unknown) => typeof t === 'string' && t.trim())) throw Error('Invalid rehearsal policy');
  // Contract budget: at most three rounds; the policy selects the count.
  return { rounds: Math.max(1, Math.min(3, p.rounds)), required_tags: p.required_tags as string[] };
}

/** Dedicated instance lane. All callers must use the same instance root; reserve its VM for this lane.
 * No stale-lock takeover: an interrupted or failed run may still have work alive on the guest.
 * Observation: durable per-round receipt and lane.json. Decision: every round passes before the next starts.
 * Recovery: inspect the guest, stop remaining work, then remove the empty rehearsal.lock directory and retry.
 */
export async function runRehearsal(o: Input) {
  if (o.target || o.skip?.length) throw Error('Rehearsal requires a ledger target and complete rounds');
  const policy = rehearsalPolicy();
  const hosts = o.hosts ?? resourceFacts({ fresh: true }).hosts;
  const eligible = eligibleWinHosts(hosts);
  const host = hosts.find(h => eligible.includes(h.host) && archFromTags(h.tags) === 'x86_64' && policy.required_tags.every(t => h.tags?.includes(t)));
  if (!host) throw Error('No eligible Azure x64 rehearsal target');
  const input = { ...o, hosts: [host] };
  if (o.dryRun) return { result: 'dry-run', rounds: policy.rounds, host: host.host, plan: await runScenario(input) };
  const dir = join(o.root, 'rtcu-rehearsal');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, 'rehearsal.lock');
  const recovery = 'Inspect guest and round receipt, stop remaining work, then remove rehearsal.lock before retrying';
  try { mkdirSync(lock); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      return { result: 'blocked', reason: `Rehearsal locked; ${recovery}` };
    throw e;
  }
  const rounds: Round[] = [];
  const receipt = { host: host.host, pr: o.pr, head: o.head, scenario: o.scenario, rounds, result: 'running', reason: '' };
  let journal = '';
  const save = () => writeFileSync(journal, JSON.stringify(receipt, null, 2), { mode: 0o600 });
  try {
    journal = join(mkdtempSync(join(dir, 'run-')), 'lane.json');
    save();
    for (let round = 0; round < policy.rounds; round++) {
      const result = await runScenario(input);
      rounds.push(result);
      save();
      if (result.result !== 'pass') {
        receipt.result = 'fail';
        receipt.reason = recovery;
        save();
        return receipt;
      }
    }
    receipt.result = 'pass';
    save();
    rmdirSync(lock);
    return receipt;
  } catch (error) {
    receipt.result = 'fail';
    receipt.reason = `${recovery}: ${String(error)}`;
    try { if (journal) save(); } catch { /* Keep the original failure and the recovery instruction visible. */ }
    throw new Error(receipt.reason, { cause: error });
  }
}
