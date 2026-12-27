import { mainRedCommits } from './adapt.js';
import type { CheckResult, CheckVerdict, PoolHost, ShardResult, TrainPorts } from './body.js';
import { infraRedOf, type Car, type LandTrainPolicy } from './plan.js';

export type TrainCheckPorts = Pick<TrainPorts, 'check' | 'shards' | 'shardCarry' | 'ledger' | 'now' | 'history'>;

export function createTrainCheck(ports: TrainCheckPorts, policySource: LandTrainPolicy | (() => LandTrainPolicy), signal?: AbortSignal) {
  const cancelled: CheckResult & ShardResult = { verdict: 'unmeasured', detail: 'DR drill drain stopped the check' };
  const head = (cars: readonly Car[]) => cars.map((car) => car.pr);
  /** Map-reduce check: one shard per policy check.shards kind (isolation off for an all-scene train), each placed round robin
   *  on the pool hosts the train manager did not move off; fan-in = red if any shard is red · unmeasured if any shard never
   *  measured (a preempted spot shard included) · green otherwise. Without shard ports = the combined check port. */
  /** TRAIN-BUNDLE-FIRST: the last `n` shard verdicts of this kind on this host (this run's ledger history ⊕ this run) are all red. */
  const history = ports.history?.() ?? [];
  // TRAIN-PREEXISTING-RED-EXCLUDE: a shard red on a bundle that main itself failed is main's red, never the host's streak
  const attributed = mainRedCommits(history);
  const shardTrail: { shard: string; host: string; verdict: string; commit?: string; main?: string; infra?: boolean; cars?: string }[] = history.filter((r) => r.event === 'train.shard')
    .map((r) => ({ shard: String(r.shard), host: String(r.host), verdict: String(r.verdict), ...(typeof r.commit === 'string' ? { commit: r.commit } : {}), ...(typeof r.main === 'string' ? { main: r.main } : {}), ...(typeof r.carsKey === 'string' ? { cars: r.carsKey } : {}), ...(r.infra ? { infra: true } : {}) }));
  const carsKey = (cars: readonly Car[]) => JSON.stringify(cars.map((c) => [c.pr, c.head]).sort((a, b) => Number(a[0]) - Number(b[0])));
  const disproved = new Set(history.filter(r => r.event === 'train.shard-red-disproved' && typeof r.redKey === 'string').map(r => String(r.redKey)));
  /** FU-RECOVERY-B1676FA4DB22B685901D-86 (12-21: tsc on car 49250 red on spot-aws-12211826-e8413691 · green on msb1 and another spot
   *  host → «Host environment suspected»): a car red that another host measures green for the same commit or cars was the red
   *  host's, so it counts as one shard-health failure on that host (two in the bench window = quarantine ⊕ a GUARDIAN Rx). */
  const disprove = (kind: string, green: string, commit: string, main: string, cars: readonly Car[]) => {
    const key = carsKey(cars);
    for (const x of shardTrail) {
      if (x.shard !== kind || x.verdict !== 'red' || x.infra || !x.host || x.host === green || x.host === 'carried') continue;
      if (x.commit !== commit && !(x.main === main && x.cars && x.cars === key)) continue;
      if (x.commit && attributed.has(x.commit)) continue;
      const once = JSON.stringify([kind, x.host, x.main && x.cars ? [x.main, x.cars] : x.commit]);
      if (disproved.has(once)) continue;
      disproved.add(once);
      const detail = `red disproved by green on ${green}`;
      ports.ledger({ event: 'train.shard-red-disproved', shard: kind, host: x.host, green, commit, cars: head(cars), redKey: once });
      try { ports.shards?.health?.fail(x.host, kind, detail); }
      catch (error) { ports.ledger({ event: 'train.shard-health-error', host: x.host, detail: String(error) }); }
    }
  };
  /** the last n shard verdicts of this kind on this host (the current one included once pushed) are all red */
  const hostRedStreak = (kind: string, host: string, n: number): boolean => {
    if (n <= 0) return false;
    const mine = shardTrail.filter((r) => r.shard === kind && r.host === host && !(r.commit && attributed.has(r.commit))).slice(-n);
    return mine.length >= n && mine.every((r) => r.verdict === 'red');
  };
  // Preserve the failed placements across retries of this commit (including a restarted train).
  const attempts = new Map<string, Map<string, number>>();
  const remember = (key: string, host: string, at: number) => {
    const seen = attempts.get(key) ?? new Map<string, number>();
    seen.set(host, at);
    attempts.set(key, seen);
  };
  for (const row of history) {
    if (row.event === 'train.shard' && row.commit && row.host && row.hostFault !== false
        && (row.verdict === 'unmeasured' || row.verdict === 'preempted' || row.infra))
      remember(`${row.commit}:${row.shard}`, String(row.host), Date.parse(String(row.at)));
  }
  const runCheck = async (commit: string, main: string, cars: readonly Car[], isolation: boolean, offset = 0, allowCarry = true): Promise<CheckResult> => {
    if (signal?.aborted) return cancelled;
    // Adaptation replaces the policy after handler construction. Snapshot it per check, keeping retry history across calls.
    const policy = typeof policySource === 'function' ? policySource() : policySource;
    if (!ports.shards) return ports.check(commit, main, cars, { isolation, ...(signal ? { signal } : {}) });
    if (cars.some(c => c.receipt.startsWith('opwaiver-'))) allowCarry = false;
    const kinds = policy.check.shards.filter((k) => k !== 'isolation' || isolation);
    const all = await ports.shards.pool();
    if (!all.length) return { verdict: 'unmeasured', detail: 'no pool host', signature: 'pool:empty' };
    const rows = await Promise.all(kinds.map(async (kind, i) => {
      // LAND-NO-SPIN (a): the same cars (same PR-own diff) on a main whose change since the verdict misses its deps = that verdict.
      const hit = (() => { try { return allowCarry && kind !== 'gates' ? ports.shardCarry?.lookup(kind, main, cars, ports.now()) ?? null : null; } catch { return null; } })();
      // A carried red lacks the complete test names. A baseline pass only applies to its exact main.
      if (hit && !(hit.row.verdict === 'red' && infraRedOf(hit.row.detail, policy)) && !(kind === 'ratchet' && (hit.row.verdict === 'red' ||
          (hit.row.detail.includes('preexisting-only') && hit.row.main !== main)))) {
        const r: ShardResult = { verdict: hit.row.verdict as CheckVerdict, detail: `carried ${hit.via} from main ${hit.row.main.slice(0, 12)} · ${hit.row.detail}` };
        ports.ledger({ event: 'train.shard-carried', shard: kind, verdict: r.verdict, commit, main, from_main: hit.row.main, from_commit: hit.row.commit, via: hit.via, cars: head(cars) });
        return { kind, host: { host: 'carried', spot: false } as PoolHost, r };
      }
      let gates = kind === 'ratchet' ? ports.shards!.ratchetPool?.(cars) : undefined;
      const health = ports.shards!.health;
      const key = `${commit}:${kind}`;
      const excluded = new Set<string>();
      try { for (const name of health?.blocked() ?? []) excluded.add(name); }
      catch (error) { ports.ledger({ event: 'train.shard-health-error', detail: String(error) }); }
      const ttl = (policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60) * 60_000;
      for (const [name, at] of attempts.get(key) ?? []) if (ports.now() - at < ttl) excluded.add(name);
      const candidates = (hosts: PoolHost[]) => {
        const untried = hosts.filter(h => !excluded.has(h.host));
        const capable = ports.shards!.capable?.(kind, untried) ?? untried;
        const preferred = capable.filter(h => !policy.check.avoidHosts.includes(h.host));
        return preferred.length ? preferred : capable;
      };
      const pool = candidates(gates ?? all);
      if (!pool.length && (gates ?? all).length) return { kind, host: { host: '', spot: false },
        r: { verdict: 'unmeasured', detail: kind + ': no untried eligible host', signature: kind + ':no-capable-host' } as ShardResult };
      const recordFailure = (name: string, detail: string) => {
        excluded.add(name);
        remember(key, name, ports.now());
        try { health?.fail(name, kind, detail); }
        catch (error) { ports.ledger({ event: 'train.shard-health-error', host: name, detail: String(error) }); }
      };
      const started = ports.now();
      const run = async (target: PoolHost) => {
        const result = await ports.shards!.run(kind, target, commit, main, cars, signal,
          gates ? pool.filter(h => !excluded.has(h.host)).map(h => h.host) : undefined, excluded);
        const name = result.measuredHost ?? target.host;
        const infra = result.infra || (result.verdict !== 'green' && infraRedOf(`${result.detail} ${result.signature ?? ''}`, policy));
        // a host that was only full is tried again soon and is not counted against its health
        const full = !!name && !!result.slotsFull && !signal?.aborted;
        if (full) { excluded.add(name); remember(key, name, ports.now() - ttl + Math.min(ttl, (health?.slotFullMin ?? ttl / 60_000) * 60_000)); }
        const fault = !full && !!name && !signal?.aborted && !isPlacementHold(kind, result)
          && !['ratchet:no-gate-host', kind + ':no-eligible-host'].includes(result.signature ?? '')
          && (result.verdict === 'unmeasured' || result.verdict === 'preempted' || !!infra);
        if (!signal?.aborted) for (const prior of result.priorUnmeasured ?? []) {
          const detail = `${kind}@${prior.host} rc=${prior.rc} · unmeasured before fallback`;
          recordFailure(prior.host, detail);
          ports.ledger({ event: 'train.shard', shard: kind, host: prior.host, commit, verdict: 'unmeasured', hostFault: true, detail });
        }
        if (fault) recordFailure(name, result.detail);
        return { ...result, hostFault: fault, infra: !!infra };
      };
      // a moved check (re-check · prefix) whose offset wraps onto the same placement shifts one more host (#43689 review: 3 hosts × 3 shards)
      const shift = pool.length > 0 && offset > 0 && offset % pool.length === 0 ? offset + 1 : offset;
      let host = pool.length ? pool[(i + shift) % pool.length]! : { host: '', spot: false };
      const observed = (result: ShardResult, target: PoolHost) =>
        result.measuredHost === undefined ? target.host : result.measuredHost;
      const placed = (target: PoolHost, result: ShardResult) => result.measuredHost && result.measuredHost !== target.host
        ? pool.find(h => h.host === result.measuredHost) ?? { host: result.measuredHost, spot: policy.check.spotHosts?.includes(result.measuredHost) ?? false }
        : target;
      const requestedHost = host.host;
      let r: ShardResult & { hostFault?: boolean } = await run(host);
      host = placed(host, r);
      const measured = observed(r, host);
      if (signal?.aborted) return { kind, host, r: cancelled };
      ports.ledger({ event: 'train.shard', shard: kind, host: measured, spot: host.spot, verdict: r.verdict, hostFault: r.hostFault, infra: r.infra, commit, main, carsKey: carsKey(cars), detail: r.detail.slice(0, 200) });
      // TRAIN-BUNDLE-FIRST: a red that is a host / infra fact (policy check.infra_red: a signal kill · a timeout · ssh · disk) is no
      // verdict on a car → unmeasured, re-hosted below · a red on a host whose last shards of this kind were all red is confirmed on
      // another host before it splits the train (12-07: ratchet@msb1 red 69 of 138 vs 29 of 87 on aws2).
      // A retry routed back to the very worker that failed this commit is not independent evidence.
      if (offset && measured && host.host !== requestedHost && r.verdict === 'red' &&
          shardTrail.some(x => x.commit === commit && x.shard === kind && x.host === host.host && x.verdict === 'red')) {
        ports.ledger({ event: 'train.shard-confirm', shard: kind, from: host.host, to: requestedHost, commit,
          verdict: 'unmeasured', cars: head(cars), detail: 'Retry returned to the failed host' });
        return { kind, host, r: { verdict: 'unmeasured', infra: true, detail: 'No independent retry host' } as ShardResult };
      }
      const infra = r.infra;
      const alreadyRehosted = kind === 'ratchet' && !!r.priorUnmeasured?.length;
      if (measured) shardTrail.push({ shard: kind, host: measured, verdict: r.verdict, commit, main, cars: carsKey(cars), ...(infra ? { infra: true } : {}) });
      const streak = r.verdict === 'red' && !infra && measured && hostRedStreak(kind, measured, (policy.check.hostRedStreak ?? 0));
      if (infra) {
        const pattern = infraRedOf(r.detail, policy) ?? 'full output';
        const isNativeModule = /node-pty|pty\.node|ERR_DLOPEN_FAILED|NODE_MODULE_VERSION|native.*(?:module|binding)|Cannot find module .*\.node/u.test(`${pattern} ${r.detail}`);
        ports.ledger({ event: 'train.shard-infra-red', shard: kind, host: measured, commit, pattern, ...(isNativeModule ? { reason: 'host/native-module' } : {}), cars: head(cars) });
        r = { verdict: 'unmeasured', detail: `Infrastructure failure: ${r.detail}`.slice(0, 400), ...(r.signature ? { signature: r.signature } : {}) };
      }
      // #43689 review: a streaky host's red that no other host can confirm is unmeasured (the serve parks repeated unmeasured cars and
      // cards once) — never a car verdict from the one host that reds everything
      if (streak && !pool.some((h) => h.host !== measured)) {
        ports.ledger({ event: 'train.shard-confirm', shard: kind, from: measured, to: null, commit, verdict: 'unmeasured', cars: head(cars), detail: 'no other pool host to confirm a streaky host red' });
        r = { verdict: 'unmeasured', detail: `host ${host.host} red streak · no other host to confirm: ${r.detail}`.slice(0, 400) };
      }
      if (streak && pool.length > 1) {
        const other = pool.find((h) => h.host !== measured && !hostRedStreak(kind, h.host, (policy.check.hostRedStreak ?? 0))) ?? pool[(i + offset + 1) % pool.length]!;
        if (other.host !== measured) {
          const confirmation = await run(other);
          const confirmedHost = placed(other, confirmation);
          const c2: ShardResult = confirmedHost.host === measured
            ? { verdict: 'unmeasured', detail: 'No independent host to confirm the red shard', signature: `${kind}:no-independent-host` } : confirmation;
          if (signal?.aborted) return { kind, host: confirmedHost, r: cancelled };
          const confirmedMeasured = observed(c2, confirmedHost);
          if (confirmedMeasured) shardTrail.push({ shard: kind, host: confirmedMeasured, verdict: c2.verdict, commit, main, cars: carsKey(cars), ...(c2.infra ? { infra: true } : {}) });
          ports.ledger({ event: 'train.shard', shard: kind, host: confirmedMeasured, verdict: c2.verdict, commit, main, carsKey: carsKey(cars), infra: c2.infra });
          ports.ledger({ event: 'train.shard-confirm', shard: kind, from: measured, to: confirmedHost.host, commit, verdict: c2.verdict, cars: head(cars), detail: c2.detail.slice(0, 200) });
          // the other host decides: red again = the cars' red · green = the first host's red was the host's · unmeasured = unmeasured
          // (#43689 review: an infra red there is unmeasured too, never a car red)
          const infra2 = c2.infra;
          host = confirmedHost;
          r = c2.verdict === 'preempted' ? { verdict: 'unmeasured', detail: c2.detail } : infra2 ? { verdict: 'unmeasured', infra: true, detail: `Infrastructure failure: ${c2.detail}`.slice(0, 400) } : c2;
        }
      }
      // A queue may outlive the snapshot that chose its host. Refresh once at timeout or when immediate refusals exhaust the pool,
      // preserving the guardian role filter and all attempts when the pool changes.
      const retryInfra = !!infra || !!r.infra;
      let refreshed = false;
      const queued = () => r.signature === kind + ':no-free-slot' || r.detail.includes('queued for guardian capacity');
      // LAND-NO-SPIN (b): an unmeasured shard is a host fact, not a verdict — measure it once more on the next pool host inside this
      // check (12-05: ratchet@gcp3/gcp4 unmeasured 131× → 133 wasted checks; each retry rebuilt the train and re-ran green shards).
      // A remote ratchet dispatcher may already have re-hosted inside this shard. Do not add a third suite attempt.
      while ((r.verdict === 'unmeasured' || r.verdict === 'preempted') && !isPlacementHold(kind, r)
          && !alreadyRehosted) {
        if (!refreshed && queued() && (ports.now() - started >= policy.check.timeoutSec * 1000
            || pool.every(h => excluded.has(h.host)))) {
          refreshed = true;
          if (gates) gates = ports.shards!.ratchetPool!(cars);
          const fresh = gates ?? await ports.shards!.pool();
          pool.splice(0, pool.length, ...candidates(fresh));
        }
        if (!pool.length || (pool.length === 1 && !queued())) break;
        const current = pool.findIndex(h => h.host === host.host);
        const next = (current + 1) % pool.length;
        excluded.add(host.host);
        const other = [...pool.slice(next), ...pool.slice(0, next)].find(h => !excluded.has(h.host));
        if (!other) break;
        if (retryInfra) ports.ledger({ event: 'train.infra_retry', shard: kind, from: host.host, to: other.host, commit, cars: head(cars) });
        ports.ledger({ event: 'train.shard-rehost', shard: kind, from: host.host, to: other.host, commit, why: r.detail.slice(0, 160) });
        const prior = host.host;
        host = other;
        const requested = host.host;
        r = await run(host);
        excluded.add(requested);
        host = placed(host, r);
        if (signal?.aborted) return { kind, host, r: cancelled };
        ports.ledger({ event: 'train.shard', shard: kind, host: host.host, spot: host.spot, verdict: r.verdict, hostFault: r.hostFault, infra: r.infra, commit, detail: r.detail.slice(0, 200), rehost: true });
        if (retryInfra && host.host === prior) r = { verdict: 'unmeasured', detail: 'No independent retry host', infra: true };
        if (r.infra) r = { verdict: 'unmeasured', detail: r.detail, infra: true };
        if (retryInfra || !queued()) break;
      }
      if ((retryInfra || r.infra) && r.verdict !== 'green' && r.verdict !== 'red')
        return { kind, host, r: { ...r, verdict: 'unmeasured' as const, infra: true } };
      if (r.verdict === 'green' && host.host && !signal?.aborted) disprove(kind, host.host, commit, main, cars);
      // A green may have been measured before this red (including on a prior train run).
      // Keep the red verdict; only attribute the disagreement to host health.
      if (r.verdict === 'red' && !r.infra && host.host && !signal?.aborted) {
        for (const green of shardTrail) {
          if (green.shard === kind && green.verdict === 'green' && !green.infra && green.host && green.host !== 'carried'
              && (green.commit === commit || (green.main === main && green.cars === carsKey(cars))))
            disprove(kind, green.host, commit, main, cars);
        }
      }
      try { if (r.verdict !== 'preempted' && kind !== 'gates') ports.shardCarry?.record(kind, main, commit, cars, { verdict: r.verdict, detail: r.detail }, ports.now()); } catch { /* observation only */ }
      return { kind, host, r };
    }));
    const missing = rows.find(x => x.r.signature === 'ratchet:no-gate-host' || isPlacementHold(x.kind, x.r));
    const detail = rows.map((x) => `${x.kind}@${x.host.host}=${x.r.verdict}`).join(' ');
    const red = rows.filter((x) => x.r.verdict === 'red');
    if (red.length) {
      return { verdict: 'red', detail: `${detail} · ${red.map((x) => x.r.detail).join(' | ').slice(0, 400)}`,
        signature: JSON.stringify(red.map((x) => [x.kind, x.r.signature ?? x.r.detail])),
        redHosts: red.every(({ r }) => r.signature && r.measuredHost !== null)
          ? Object.fromEntries(red.map(({ kind, host, r }) => [kind, r.measuredHost ?? host.host])) : {},
        failingTests: [...new Set(red.flatMap(x => x.r.failingTests ?? []))],
        failingFiles: [...new Set(red.flatMap((x) => x.r.failingFiles ?? []))] };
    }
    const unmeasuredDetail = `${detail} · ${rows.filter(x => x.r.verdict !== 'green' || x.r.infra).map(x => `${x.kind}@${x.host.host}: ${x.r.detail}`).join(' | ')}`;
    if (rows.some(x => x.r.infra)) return { verdict: 'unmeasured', detail: unmeasuredDetail, infra: true };
    if (missing) return { verdict: 'unmeasured', detail: missing.r.detail, signature: missing.r.signature };
    if (rows.some((x) => x.r.verdict !== 'green')) return { verdict: 'unmeasured', detail: unmeasuredDetail, signature: JSON.stringify(rows.filter((x) => x.r.verdict !== 'green').map((x) => [x.kind, x.r.verdict])) };
    return { verdict: 'green', detail, signature: '' };
  };
  return Object.assign(runCheck, { excludeMainRed: (commit: string) => { attributed.add(commit); } });
}

function isPlacementHold(kind: string, result: ShardResult): boolean {
  return result.signature === `${kind}:no-capable-host` || result.signature === `${kind}:no-independent-host`;
}
