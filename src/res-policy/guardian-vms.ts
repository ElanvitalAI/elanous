// GUARDIAN-RES-SPOT-KNOWN (0.4.12 P0 · 대표 12-11 08:4x «수호자 스스로 띄웠는데 스스로 등록 방법을 모르면 큰 문제»).
// Situation: the guardian-spot door launched spot workers (VM ledger rows · source guardian-spot · market spot) but the RES patrol knew
// only paidHostsFor('burst') — a spot worker has no burst role, so RES carded its own VMs to OP as «unknown-vm · 정책 밖» and left
// their cost out of the daily spend. Resolution: a VM the guardian started is known from the moment its start row lands in the VM
// ledger — the ledger row (source = the door · hourlyUsd = the price it was started at) is the only judgment input; no role literal,
// no host-name pattern.
// 세 얼굴: 관측 = the VM ledger (cloud-meter.jsonl) the spot / burst doors append to / 판단 근거 = last confirmed row per host:
// start from an owner source (graphs/policies/res-guardian-vms.yaml) → known ⊕ charged at its ledger price / 수복과 인계 = a stop row
// (reclaim · retire) drops it from the known set the same tick; a VM started outside the guardian's doors stays unknown-vm → OP.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export interface GuardianVmPolicy {
  readonly ownerSources: readonly string[];
  readonly meterPath: string;
}

/** A VM the guardian started that the ledger still shows as up. */
export interface GuardianVm {
  readonly host: string;
  readonly instanceId: string | null;
  readonly provider: string | null;
  /** spot · on-demand · … (ledger `market`; null when the row did not say). */
  readonly market: string | null;
  /** The ledger price (USD/h) the VM was started at; null = the row carried none (callers fall back to the RES price). */
  readonly hourlyUsd: number | null;
  readonly startedAt: string;
  readonly source: string;
}

export const guardianVmPolicyPath = (): string =>
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'graphs', 'policies', 'res-guardian-vms.yaml');

export function parseGuardianVmPolicy(text: string): GuardianVmPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('res-guardian-vms policy: not a mapping');
  const owners = raw.owner_sources;
  if (!Array.isArray(owners) || !owners.length || !owners.every((s) => typeof s === 'string' && s.trim())) throw new Error('res-guardian-vms policy: owner_sources must be a non-empty string list');
  const meterPath = raw.meter_path;
  if (typeof meterPath !== 'string' || !meterPath.trim()) throw new Error('res-guardian-vms policy: meter_path must be a string');
  return { ownerSources: owners as string[], meterPath };
}

export function loadGuardianVmPolicy(path = guardianVmPolicyPath()): GuardianVmPolicy {
  return parseGuardianVmPolicy(readFileSync(path, 'utf8'));
}

const price = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * Pure: fold the VM ledger (JSONL) into the guardian's live VMs. The last confirmed row per host decides — start from an owner
 * source = live · anything else (stop · a start from another door) = not the guardian's live VM. Torn lines are skipped.
 */
export function guardianVmsFromMeter(meterJsonl: string, policy: Pick<GuardianVmPolicy, 'ownerSources'>): GuardianVm[] {
  const owners = new Set(policy.ownerSources);
  const last = new Map<string, Record<string, unknown>>();
  for (const line of meterJsonl.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    row = parsed as Record<string, unknown>;
    const host = text(row.host);
    if (!host || (row.result !== undefined && row.result !== 'confirmed')) continue;
    if (row.action !== 'start' && row.action !== 'stop') continue;
    last.set(host, row);
  }
  const out: GuardianVm[] = [];
  for (const [host, row] of last) {
    const source = text(row.source);
    if (row.action !== 'start' || !source || !owners.has(source)) continue;
    out.push({ host, instanceId: text(row.instanceId), provider: text(row.provider), market: text(row.market),
      hourlyUsd: price(row.hourlyUsd), startedAt: text(row.ts) ?? '', source });
  }
  return out.sort((a, b) => a.host.localeCompare(b.host));
}

/** Live read: the VM ledger under the seat-state root, folded by the policy. A missing ledger = no guardian VMs; any other read error throws. */
export function readGuardianVms(seatState: string, policy: GuardianVmPolicy = loadGuardianVmPolicy()): GuardianVm[] {
  let meter = '';
  try { meter = readFileSync(join(seatState, policy.meterPath), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; /* no ledger yet */ }
  return guardianVmsFromMeter(meter, policy);
}
