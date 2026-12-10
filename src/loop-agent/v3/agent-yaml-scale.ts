import { isObj, str } from './agent-yaml-values.js';

export const SCALE_SHARD_KEYS = ['cell+head', 'cell', 'pr+head', 'item'] as const;
export type ScaleShardBy = (typeof SCALE_SHARD_KEYS)[number];
export interface AgentScalePolicy {
  readonly queueAgeTargetMin: number;
  readonly maxParallel: number;
  readonly perHost: number;
  readonly shardBy: ScaleShardBy;
  readonly leaseTtlMin: number;
  /** SCALE-POISON-PARK: door failures of one item (same id = same cell/PR@head) before it is parked · null = never park (legacy). */
  readonly retryMax?: number | null;
  /** SCALE-POISON-PARK: back-off before a failed item may be leased again (doubles per attempt). */
  readonly retryBackoffMin?: number | null;
  /** SCALE-POISON-PARK: how long a parked item stays out of the queue (a new head = a new item, so it re-enters at once). */
  readonly parkMin?: number | null;
  /** ELAN-CAPSULE-TASK (대표 12-06 «판정국·리뷰 캡슐은 엘란이긴 한 거죠?»): the work kinds whose capsule is a task Elan of `template`
   *  (kit/loop-scale-out/elan-runner — startElan through the one assignment door · its own lease · body · memory) · absent = plain door. */
  readonly elan?: { readonly template: string; readonly kinds: readonly string[] } | null;
}

export type ParseAgentScale = (
  raw: unknown,
  resolve: (value: unknown, path: string) => { n: number } | null,
  errors: string[],
) => AgentScalePolicy | null;

export const parseAgentScale: ParseAgentScale = (raw, resolve, errors) => {
  let scale: AgentScalePolicy | null = null;
  if (raw !== undefined) {
    const sc = isObj(raw) ? raw : null;
    if (!sc) {
      errors.push('scale: must be an object { queue_age_target_min, max_parallel, per_host, shard_by, lease_ttl_min? }');
    } else {
      const qTarget = sc.queue_age_target_min === undefined ? null : resolve(sc.queue_age_target_min, 'scale.queue_age_target_min');
      const maxPar = sc.max_parallel === undefined ? null : resolve(sc.max_parallel, 'scale.max_parallel');
      const perHost = sc.per_host === undefined ? null : resolve(sc.per_host, 'scale.per_host');
      const leaseTtl = sc.lease_ttl_min === undefined ? null : resolve(sc.lease_ttl_min, 'scale.lease_ttl_min');
      const shardRaw = str(sc.shard_by);
      // SCALE-POISON-PARK: optional retry / back-off / park numbers (absent = legacy · every value from agent.yaml)
      const optNum = (k: 'retry_max' | 'retry_backoff_min' | 'park_min'): number | null => {
        if (sc[k] === undefined) return null;
        const r = resolve(sc[k], `scale.${k}`);
        if (!r || !(r.n > 0) || (k === 'retry_max' && !Number.isInteger(r.n))) { errors.push(`scale.${k} must be a positive ${k === 'retry_max' ? 'integer' : 'number'} or $policies.<name>`); return null; }
        return r.n;
      };
      const retryMax = optNum('retry_max'); const retryBackoffMin = optNum('retry_backoff_min'); const parkMin = optNum('park_min');
      // ELAN-CAPSULE-TASK: `elan: { template, kinds }` — which work kinds run as task Elans (names only · the template lints on its own)
      let scaleElan: { template: string; kinds: string[] } | null = null;
      if (sc.elan !== undefined) {
        const e = isObj(sc.elan) ? sc.elan : null;
        const kinds = e && Array.isArray(e.kinds) ? e.kinds.map(x => str(x)).filter(Boolean) : [];
        if (!e || !/^[a-z][a-z0-9-]{0,62}$/u.test(str(e.template)) || !kinds.length) errors.push('scale.elan must be { template: <_templates id>, kinds: [judge-candidate | e4-run | security-review | generic …] }');
        else scaleElan = { template: str(e.template), kinds };
      }
      if (!qTarget || !(qTarget.n > 0)) errors.push('scale.queue_age_target_min must be a positive number or $policies.<name>');
      if (!maxPar || !Number.isInteger(maxPar.n) || maxPar.n < 1) errors.push('scale.max_parallel must be a positive integer or $policies.<name>');
      if (!perHost || !Number.isInteger(perHost.n) || perHost.n < 1) errors.push('scale.per_host must be a positive integer or $policies.<name>');
      if (maxPar && perHost && perHost.n > maxPar.n) errors.push(`scale.per_host (${perHost.n}) cannot exceed scale.max_parallel (${maxPar.n})`);
      if (!(SCALE_SHARD_KEYS as readonly string[]).includes(shardRaw)) {
        errors.push(`scale.shard_by must be one of ${SCALE_SHARD_KEYS.join('|')} (got ${shardRaw || '—'})`);
      }
      if (sc.lease_ttl_min !== undefined && (!leaseTtl || !(leaseTtl.n > 0))) {
        errors.push('scale.lease_ttl_min must be a positive number or $policies.<name>');
      }
      if (qTarget && qTarget.n > 0 && maxPar && Number.isInteger(maxPar.n) && maxPar.n >= 1 && perHost && Number.isInteger(perHost.n) && perHost.n >= 1 && perHost.n <= maxPar.n && (SCALE_SHARD_KEYS as readonly string[]).includes(shardRaw)) {
        scale = {
          queueAgeTargetMin: qTarget.n,
          maxParallel: maxPar.n,
          perHost: perHost.n,
          shardBy: shardRaw as ScaleShardBy,
          leaseTtlMin: leaseTtl && leaseTtl.n > 0 ? leaseTtl.n : qTarget.n,
          ...(retryMax !== null ? { retryMax } : {}),
          ...(retryBackoffMin !== null ? { retryBackoffMin } : {}),
          ...(parkMin !== null ? { parkMin } : {}),
          ...(scaleElan ? { elan: scaleElan } : {}),
        };
      }
    }
  }
  return scale;
};
