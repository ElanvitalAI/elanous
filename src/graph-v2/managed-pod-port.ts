// CANVAS-PORT-MANAGED-POD (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §6 ② · §17.7 ⑦ 매니지드 Pod 대여) — the computer port
// value «managed Pod» on a weave node.
//
// S: a weave node that needs a GPU had no way to say «rent one for me»: the person picked a host by hand (or a host name ended
//    up in the YAML), nothing showed the cost before it started, and a node that failed half-way left the machine running.
// C: the pieces exist — the guardian lease door (src/res-graphs/burst.ts: requestLease · updateLease · receipts — one lease
//    ledger for Pods, bursts and services, WORKFLOW-CANVAS §19 «같은 원장 하나») and the node capability boundary the runner
//    already dispatches through. A pod provider (RunPod, a cloud) sits behind one boundary; the canvas names no host and no model.
// Q: how does `computer: managed-pod` on a node become one lease row with a cost estimate card BEFORE start, run the node on the
//    leased body, and always stop the lease when the node ends — failure and throw included (잔재 0)?
// A: `parseComputerPort(raw)` — the lowering check (lower.ts): `computer: managed-pod` or `{ kind: managed-pod, gpu?, ttl_min?,
//    budget_usd? }` → node input `computer: {...}`. `withManagedPod(provider, deps)` wraps a capability provider:
//      quote (pod boundary) → cost estimate card (before anything starts) → requestLease (owner weave-node: the burst graph never
//      touches it) → pod start → lease active → inner provider runs with `body: { kind: managed-pod, podId }` → finally: pod stop
//      ⊕ lease stopped ⊕ receipt, whatever the inner provider did.
//    The pod boundary is an interface (`PodBoundary`): the tests pass a fake one — no cloud call here.
//
// 세 얼굴: 관측 = the lease ledger (`leases.json` · `receipts.jsonl`: lease-requested · lease-active · lease-stopped) ⊕ `pod-cards.jsonl`
//          (the estimate) ⊕ node evidence { leaseId, podId, estimate } / 판단 근거 = the node's `computer:` port (YAML) ⊕ the
//          provider's quote / 수복과 인계 = a failed start stops what started and marks the lease failed; a node failure or a throw
//          still stops the pod and the lease (the stop is in `finally`); a stop that fails is recorded `stop-failed` for the guardian.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';
import { receipt, requestLease, updateLease, type Lease } from '../res-graphs/burst.js';

export const MANAGED_POD = 'managed-pod' as const;
const GPU_RE = /^[a-z0-9][a-z0-9-]{0,31}$/u;

export interface ManagedPodPort {
  readonly kind: typeof MANAGED_POD;
  /** A GPU class word the pod boundary understands (never a host name). */
  readonly gpu: string | null;
  readonly ttlMin: number | null;
  readonly budgetUsd: number | null;
}

/** Pure: the lowering check. Other computer values (Auto · a role) are not this port's business → `port: null, error: null`. */
export function parseComputerPort(raw: unknown): { port: ManagedPodPort | null; error: string | null } {
  if (raw === MANAGED_POD) return { port: { kind: MANAGED_POD, gpu: null, ttlMin: null, budgetUsd: null }, error: null };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { port: null, error: null };
  const o = raw as Record<string, unknown>;
  if (o.kind !== MANAGED_POD) return { port: null, error: null };
  const extra = Object.keys(o).filter((k) => !['kind', 'gpu', 'ttl_min', 'budget_usd'].includes(k));
  if (extra.length) return { port: null, error: `computer(managed-pod) 에는 kind · gpu · ttl_min · budget_usd 만 쓴다 (${extra.join(', ')})` };
  if (o.gpu !== undefined && (typeof o.gpu !== 'string' || !GPU_RE.test(o.gpu))) return { port: null, error: 'computer.gpu 는 GPU 등급 낱말(영문 소문자·숫자·-)' };
  if (o.ttl_min !== undefined && !(Number.isSafeInteger(o.ttl_min) && (o.ttl_min as number) > 0 && (o.ttl_min as number) <= 24 * 60)) return { port: null, error: 'computer.ttl_min 은 1..1440 분' };
  if (o.budget_usd !== undefined && !(typeof o.budget_usd === 'number' && o.budget_usd > 0)) return { port: null, error: 'computer.budget_usd 는 양수' };
  return { port: { kind: MANAGED_POD, gpu: (o.gpu as string | undefined) ?? null, ttlMin: (o.ttl_min as number | undefined) ?? null, budgetUsd: (o.budget_usd as number | undefined) ?? null }, error: null };
}

/** The pod provider boundary (RunPod · a cloud · a test fake). */
export interface PodBoundary {
  /** Price before start: USD/hour for this spec and the ttl the provider will hold it at most. */
  quote(spec: { gpu: string | null }): Promise<{ ratePerHourUsd: number; ttlMin: number }> | { ratePerHourUsd: number; ttlMin: number };
  start(spec: { gpu: string | null; leaseId: string; ttlMin: number }): Promise<{ podId: string }> | { podId: string };
  stop(podId: string): Promise<void> | void;
}

export interface ManagedPodDeps {
  /** The lease door root (the guardian's RES graph state in live · a temp dir in tests). */
  readonly leaseRoot: string;
  readonly pods: PodBoundary;
  readonly requester?: string;
  readonly now?: () => Date;
}

export interface PodEstimateCard {
  readonly kind: 'pod-cost-estimate';
  readonly nodeId: string;
  readonly runId: string;
  readonly gpu: string | null;
  readonly ratePerHourUsd: number;
  readonly ttlMin: number;
  readonly maxUsd: number;
  readonly budgetUsd: number | null;
}

const portOf = (input: unknown): ManagedPodPort | null => {
  const c = input && typeof input === 'object' ? (input as Record<string, unknown>).computer : undefined;
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  return parseComputerPort({ kind: o.kind, ...(o.gpu == null ? {} : { gpu: o.gpu }), ...(o.ttlMin == null ? {} : { ttl_min: o.ttlMin }), ...(o.budgetUsd == null ? {} : { budget_usd: o.budgetUsd }) }).port;
};

/** Wrap a capability provider: a node whose computer port is managed-pod runs on a leased pod that is always stopped after. */
export function withManagedPod(provider: GraphCapabilityProviderDeclaration, deps: ManagedPodDeps): GraphCapabilityProviderDeclaration {
  const now = deps.now ?? (() => new Date());
  return {
    ...provider,
    invoke: async (context) => {
      const port = portOf(context.nodeInput ?? context.input);
      if (!port) return provider.invoke(context);
      const quote = await deps.pods.quote({ gpu: port.gpu });
      const ttlMin = Math.min(port.ttlMin ?? quote.ttlMin, quote.ttlMin);
      const maxUsdExact = quote.ratePerHourUsd * ttlMin / 60;
      const card: PodEstimateCard = { kind: 'pod-cost-estimate', nodeId: context.nodeId, runId: context.runId, gpu: port.gpu,
        ratePerHourUsd: quote.ratePerHourUsd, ttlMin, maxUsd: Math.ceil(maxUsdExact * 100) / 100, budgetUsd: port.budgetUsd };
      // the estimate is on record before anything starts
      mkdirSync(deps.leaseRoot, { recursive: true });
      appendFileSync(join(deps.leaseRoot, 'pod-cards.jsonl'), `${JSON.stringify({ at: now().toISOString(), ...card })}\n`);
      // the unrounded estimate is what is held against the budget (the card shows it rounded up)
      if (port.budgetUsd !== null && maxUsdExact > port.budgetUsd) {
        return { ok: false, outcome: 'needs-human', error: 'pod-estimate-over-budget', evidence: { card } };
      }
      const host = `pod-${context.runId}-${context.nodeId}`.toLowerCase().replace(/[^a-z0-9-]/gu, '-').slice(0, 60);
      const lease: Lease = requestLease(deps.leaseRoot, { host, ttlMin, budgetUsd: port.budgetUsd, ratePerHourUsd: quote.ratePerHourUsd,
        reason: `weave node ${context.nodeId} (${context.graphId}/${context.runId}) · managed pod`, requester: deps.requester ?? 'weave', owner: 'weave-node' }, now());
      let podId: string | null = null;
      const stop = async (state: 'stopped' | 'failed', why: string) => {
        let stopError: string | null = null;
        if (podId !== null) { try { await deps.pods.stop(podId); } catch (error) { stopError = String(error).slice(0, 200); } }
        const at = now();
        updateLease(deps.leaseRoot, lease.id, { state: stopError ? 'failed' : state, stoppedAt: at.toISOString(), note: stopError ? `stop-failed: ${stopError}` : why });
        receipt(deps.leaseRoot, { kind: stopError ? 'lease-stop-failed' : 'lease-stopped', lease: lease.id, host, podId, why, owner: 'weave-node' }, at);
      };
      try {
        podId = (await deps.pods.start({ gpu: port.gpu, leaseId: lease.id, ttlMin })).podId;
      } catch (error) {
        await stop('failed', `start failed: ${String(error).slice(0, 160)}`);
        return { ok: false, outcome: 'failed', error: 'pod-start-failed', evidence: { card, leaseId: lease.id } };
      }
      let outcome = 'unknown';
      // from the moment the pod is up everything — the ledger writes included — sits inside the stop's `finally`
      try {
        const startedAt = now();
        updateLease(deps.leaseRoot, lease.id, { state: 'active', startedAt: startedAt.toISOString(), endsAt: new Date(startedAt.getTime() + ttlMin * 60_000).toISOString(), note: `pod ${podId}` });
        receipt(deps.leaseRoot, { kind: 'lease-active', lease: lease.id, host, podId, owner: 'weave-node' }, startedAt);
        const result = await provider.invoke({ ...context, body: { kind: MANAGED_POD, podId, leaseId: lease.id } } as typeof context);
        outcome = String((result as { outcome?: unknown }).outcome ?? (result.ok ? 'ok' : 'failed'));
        return { ...result, evidence: { ...((result as { evidence?: Record<string, unknown> }).evidence ?? {}), leaseId: lease.id, podId, estimate: card } };
      } catch (error) {
        outcome = 'error';
        throw error;
      } finally {
        await stop('stopped', `node ended (${outcome})`);
      }
    },
  };
}
