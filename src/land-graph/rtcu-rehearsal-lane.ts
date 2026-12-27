import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { archFromTags, eligibleWinHosts, runScenario } from './win-scenario-runner.js';

type Input = Parameters<typeof runScenario>[0];
type Round = Awaited<ReturnType<typeof runScenario>>;

const activeLanes = new AsyncLocalStorage<Set<string>>();
const laneQueues = new Map<string, Promise<void>>();

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function activeOwnerPid(activeFile: string): number | null {
  try {
    const parsed = JSON.parse(readFileSync(activeFile, 'utf8')) as { pid?: unknown };
    return typeof parsed.pid === 'number' && isPidAlive(parsed.pid) ? parsed.pid : null;
  } catch {
    return null;
  }
}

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
  const matching = hosts.filter(h => eligible.includes(h.host) && archFromTags(h.tags) === 'x86_64' && policy.required_tags.every(t => h.tags?.includes(t)));
  if (!matching.length) throw Error('No eligible Azure x64 rehearsal target');
  const input = { ...o, hosts: matching };
  if (o.dryRun) return { result: 'dry-run', rounds: policy.rounds, host: matching[0].host, plan: await runScenario(input) };
  const dir = join(o.root, 'rtcu-rehearsal');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, 'rehearsal.lock');
  const activeFile = join(dir, 'rehearsal.active');
  const recovery = 'Inspect guest and round receipt, stop remaining work, then remove rehearsal.lock before retrying';

  if (activeLanes.getStore()?.has(dir)) {
    return { result: 'blocked', reason: `Rehearsal locked; ${recovery}` };
  }

  // Queue concurrent submissions for the same lane root rather than returning blocked.
  while (true) {
    const pending = laneQueues.get(dir);
    if (pending) {
      await pending;
      continue;
    }
    if (activeOwnerPid(activeFile) !== null) {
      // Poll for the other process to release the lane without busy-spinning.
      await new Promise(resolveWait => setTimeout(resolveWait, 25));
      continue;
    }
    break;
  }

  let releaseQueue!: () => void;
  const queueGate = new Promise<void>(resolveGate => { releaseQueue = resolveGate; });
  laneQueues.set(dir, queueGate);

  try {
    try { mkdirSync(lock); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST')
        return { result: 'blocked', reason: `Rehearsal locked; ${recovery}` };
      throw e;
    }
    writeFileSync(activeFile, JSON.stringify({ pid: process.pid }), { mode: 0o600 });

    const nextActive = new Set(activeLanes.getStore());
    nextActive.add(dir);
    return await activeLanes.run(nextActive, async () => {
      const rounds: Round[] = [];
      const receipt = { host: matching[0].host, pr: o.pr, head: o.head, scenario: o.scenario, rounds, result: 'running', reason: '' };
      let journal = '';
      const save = () => writeFileSync(journal, JSON.stringify(receipt, null, 2), { mode: 0o600 });
      try {
        journal = join(mkdtempSync(join(dir, 'run-')), 'lane.json');
        save();
        for (let round = 0; round < policy.rounds; round++) {
          const result = await runScenario(input);
          const receiptHost = result.receipt && 'host' in result.receipt ? result.receipt.host : undefined;
          const usedHost = receiptHost
            && matching.find(h => createHash('sha256').update(h.host).digest('hex') === receiptHost)?.host;
          if (usedHost) receipt.host = usedHost;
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
    });
  } finally {
    rmSync(activeFile, { force: true });
    if (laneQueues.get(dir) === queueGate) laneQueues.delete(dir);
    releaseQueue();
  }
}
