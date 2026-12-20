import type { CheckResult, CheckVerdict, PoolHost, ShardResult, TrainPorts } from './body.js';
import { infraRedOf, type Car, type LandTrainPolicy } from './plan.js';

export type TrainCheckPorts = Pick<TrainPorts, 'check' | 'shards' | 'shardCarry' | 'ledger' | 'now' | 'history'>;

export function createTrainCheck(ports: TrainCheckPorts, policy: LandTrainPolicy, signal?: AbortSignal) {
  const cancelled: CheckResult & ShardResult = { verdict: 'unmeasured', detail: 'DR drill drain stopped the check' };
  const head = (cars: readonly Car[]) => cars.map((car) => car.pr);
  /** Map-reduce check: one shard per policy check.shards kind (isolation off for an all-scene train), each placed round robin
   *  on the pool hosts the train manager did not move off; fan-in = red if any shard is red · unmeasured if any shard never
   *  measured (a preempted spot shard included) · green otherwise. Without shard ports = the combined check port. */
  /** TRAIN-BUNDLE-FIRST: the last `n` shard verdicts of this kind on this host (this run's ledger history ⊕ this run) are all red. */
  const shardTrail: { shard: string; host: string; verdict: string }[] = (ports.history?.() ?? []).filter((r) => r.event === 'train.shard')
    .map((r) => ({ shard: String(r.shard), host: String(r.host), verdict: String(r.verdict) }));
  /** the last n shard verdicts of this kind on this host (the current one included once pushed) are all red */
  const hostRedStreak = (kind: string, host: string, n: number): boolean => {
    if (n <= 0) return false;
    const mine = shardTrail.filter((r) => r.shard === kind && r.host === host).slice(-n);
    return mine.length >= n && mine.every((r) => r.verdict === 'red');
  };
  const runCheck = async (commit: string, main: string, cars: readonly Car[], isolation: boolean, offset = 0, allowCarry = true): Promise<CheckResult> => {
    if (signal?.aborted) return cancelled;
    if (!ports.shards) return ports.check(commit, main, cars, { isolation, ...(signal ? { signal } : {}) });
    if (cars.some(c => c.receipt.startsWith('opwaiver-'))) allowCarry = false;
    const kinds = policy.check.shards.filter((k) => k !== 'isolation' || isolation);
    const all = await ports.shards.pool();
    const hosts = all.filter((h) => !policy.check.avoidHosts.includes(h.host));
    const generalPool = hosts.length ? hosts : all;
    if (!generalPool.length) return { verdict: 'unmeasured', detail: 'no pool host', signature: 'pool:empty' };
    const rows = await Promise.all(kinds.map(async (kind, i) => {
      // LAND-NO-SPIN (a): the same cars (same PR-own diff) on a main whose change since the verdict misses its deps = that verdict.
      const hit = (() => { try { return allowCarry ? ports.shardCarry?.lookup(kind, main, cars, ports.now()) ?? null : null; } catch { return null; } })();
      if (hit) {
        const r: ShardResult = { verdict: hit.row.verdict as CheckVerdict, detail: `carried ${hit.via} from main ${hit.row.main.slice(0, 12)} · ${hit.row.detail}` };
        ports.ledger({ event: 'train.shard-carried', shard: kind, verdict: r.verdict, commit, main, from_main: hit.row.main, from_commit: hit.row.commit, via: hit.via, cars: head(cars) });
        return { kind, host: { host: 'carried', spot: false } as PoolHost, r };
      }
      const gates = kind === 'ratchet' ? ports.shards!.ratchetPool?.(cars) : undefined;
      const pool = gates ?? generalPool;
      const run = (target: PoolHost) => ports.shards!.run(kind, target, commit, main, cars, signal, gates?.map(h => h.host));
      // a moved check (re-check · prefix) whose offset wraps onto the same placement shifts one more host (#43689 review: 3 hosts × 3 shards)
      const shift = pool.length > 0 && offset > 0 && offset % pool.length === 0 ? offset + 1 : offset;
      let host = pool.length ? pool[(i + shift) % pool.length]! : { host: '', spot: false };
      const placed = (target: PoolHost, result: ShardResult) => result.measuredHost && result.measuredHost !== target.host
        ? pool.find(h => h.host === result.measuredHost) ?? { host: result.measuredHost, spot: policy.check.spotHosts?.includes(result.measuredHost) ?? false }
        : target;
      let r = await run(host);
      host = placed(host, r);
      if (signal?.aborted) return { kind, host, r: cancelled };
      ports.ledger({ event: 'train.shard', shard: kind, host: host.host, spot: host.spot, verdict: r.verdict, commit, detail: r.detail.slice(0, 200) });
      // TRAIN-BUNDLE-FIRST: a red that is a host / infra fact (policy check.infra_red: a signal kill · a timeout · ssh · disk) is no
      // verdict on a car → unmeasured, re-hosted below · a red on a host whose last shards of this kind were all red is confirmed on
      // another host before it splits the train (12-07: ratchet@msb1 red 69 of 138 vs 29 of 87 on aws2).
      const infra = r.verdict === 'red' ? infraRedOf(`${r.detail} ${r.signature ?? ''}`, policy) : null;
      shardTrail.push({ shard: kind, host: host.host, verdict: r.verdict });
      // #43689 review: the streak counts the current red (host_red_streak 2 = this red ⊕ the one before it)
      const streak = r.verdict === 'red' && !infra && hostRedStreak(kind, host.host, (policy.check.hostRedStreak ?? 0));
      if (infra) { ports.ledger({ event: 'train.shard-infra-red', shard: kind, host: host.host, commit, pattern: infra, cars: head(cars) }); r = { verdict: 'unmeasured', detail: `infra red (${infra}): ${r.detail}`.slice(0, 400) }; }
      // #43689 review: a streaky host's red that no other host can confirm is unmeasured (the serve parks repeated unmeasured cars and
      // cards once) — never a car verdict from the one host that reds everything
      if (streak && !pool.some((h) => h.host !== host.host)) {
        ports.ledger({ event: 'train.shard-confirm', shard: kind, from: host.host, to: null, commit, verdict: 'unmeasured', cars: head(cars), detail: 'no other pool host to confirm a streaky host red' });
        r = { verdict: 'unmeasured', detail: `host ${host.host} red streak · no other host to confirm: ${r.detail}`.slice(0, 400) };
      }
      if (streak && pool.length > 1) {
        const other = pool.find((h) => h.host !== host.host && !hostRedStreak(kind, h.host, (policy.check.hostRedStreak ?? 0))) ?? pool[(i + offset + 1) % pool.length]!;
        if (other.host !== host.host) {
          const confirmation = await run(other);
          const confirmedHost = placed(other, confirmation);
          const c2: ShardResult = confirmedHost.host === host.host
            ? { verdict: 'unmeasured', detail: 'No independent host to confirm the red shard', signature: `${kind}:no-independent-host` } : confirmation;
          if (signal?.aborted) return { kind, host: confirmedHost, r: cancelled };
          shardTrail.push({ shard: kind, host: confirmedHost.host, verdict: c2.verdict });
          ports.ledger({ event: 'train.shard-confirm', shard: kind, from: host.host, to: confirmedHost.host, commit, verdict: c2.verdict, cars: head(cars), detail: c2.detail.slice(0, 200) });
          // the other host decides: red again = the cars' red · green = the first host's red was the host's · unmeasured = unmeasured
          // (#43689 review: an infra red there is unmeasured too, never a car red)
          const infra2 = c2.verdict === 'red' ? infraRedOf(`${c2.detail} ${c2.signature ?? ''}`, policy) : null;
          host = confirmedHost;
          r = c2.verdict === 'preempted' ? { verdict: 'unmeasured', detail: c2.detail } : infra2 ? { verdict: 'unmeasured', detail: `infra red (${infra2}): ${c2.detail}`.slice(0, 400) } : c2;
        }
      }
      // LAND-NO-SPIN (b): an unmeasured shard is a host fact, not a verdict — measure it once more on the next pool host inside this
      // check (12-05: ratchet@gcp3/gcp4 unmeasured 131× → 133 wasted checks; each retry rebuilt the train and re-ran green shards).
      if ((r.verdict === 'unmeasured' || r.verdict === 'preempted') && pool.length > 1 && !isPlacementHold(kind, r)) {
        const current = pool.findIndex(h => h.host === host.host);
        const next = (current + 1) % pool.length;
        const other = pool[next]!.host !== host.host ? pool[next] : pool.find(h => h.host !== host.host);
        if (other) {
          ports.ledger({ event: 'train.shard-rehost', shard: kind, from: host.host, to: other.host, commit, why: r.detail.slice(0, 160) });
          host = other;
          r = await run(host);
          host = placed(host, r);
          if (signal?.aborted) return { kind, host, r: cancelled };
          ports.ledger({ event: 'train.shard', shard: kind, host: host.host, spot: host.spot, verdict: r.verdict, commit, detail: r.detail.slice(0, 200), rehost: true });
        }
      }
      try { if (r.verdict !== 'preempted') ports.shardCarry?.record(kind, main, commit, cars, { verdict: r.verdict, detail: r.detail }, ports.now()); } catch { /* observation only */ }
      return { kind, host, r };
    }));
    const missing = rows.find(x => x.r.signature === 'ratchet:no-gate-host' || isPlacementHold(x.kind, x.r));
    const detail = rows.map((x) => `${x.kind}@${x.host.host}=${x.r.verdict}`).join(' ');
    const red = rows.filter((x) => x.r.verdict === 'red');
    if (red.length) {
      return { verdict: 'red', detail: `${detail} · ${red.map((x) => x.r.detail).join(' | ').slice(0, 400)}`,
        signature: JSON.stringify(red.map((x) => [x.kind, x.r.signature ?? x.r.detail])),
        redHosts: red.every(({ r }) => r.signature)
          ? Object.fromEntries(red.map(({ kind, host, r }) => [kind, r.measuredHost ?? host.host])) : {},
        failingFiles: [...new Set(red.flatMap((x) => x.r.failingFiles ?? []))] };
    }
    if (missing) return { verdict: 'unmeasured', detail: missing.r.detail, signature: missing.r.signature };
    if (rows.some((x) => x.r.verdict !== 'green')) return { verdict: 'unmeasured', detail, signature: JSON.stringify(rows.filter((x) => x.r.verdict !== 'green').map((x) => [x.kind, x.r.verdict])) };
    return { verdict: 'green', detail, signature: '' };
  };
  return runCheck;
}

function isPlacementHold(kind: string, result: ShardResult): boolean {
  return result.signature === `${kind}:no-capable-host` || result.signature === `${kind}:no-independent-host`;
}
