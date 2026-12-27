// HOT-FILE-SPLIT-WIN-RECEIPT-RUNNER — where a PR's Windows run goes: host facts → a plain Windows host or a Parallels VM carrier,
// and whether a PR is x64-sensitive. Split out of win-receipt-runner.ts (behaviour unchanged).
import { Glob } from 'bun';
import type { HostFact } from '../kit/resource-facts/index.js';
import type { PrInfo } from './land-graph.js';
import { runnerPolicy } from './win-receipt-runner-policy.js';

export type Host = Pick<HostFact, 'host' | 'health' | 'tags' | 'roles' | 'hq' | 'paid' | 'paidApproved' | 'registryHealth'>;

const tagValue = (h: Host, axis: string) => {
  const v = (h.tags ?? []).filter(t => t.startsWith(axis + ':')).map(t => t.slice(axis.length + 1));
  return v.length === 1 ? v[0]! : null;
};
/** Where a PR's Windows run goes: a plain Windows host (ssh · pwsh) or a VM carrier (Parallels on a ledger host). */
export type WinTarget =
  | { kind: 'ssh'; host: string; arch: string | null }
  | { kind: 'prl'; host: string; vm: string; snapshot: string; arch: string | null };

/** x64-sensitive rows (WIN-TEST-HOST-PARALLELS-REGISTER E2): a policy path glob, a label, or a marker in the title/body. */
export function x64Sensitive(pr: Pick<PrInfo, 'files' | 'labels' | 'title' | 'body'>, p = runnerPolicy()) {
  const x = p.prl.x64_sensitive;
  return pr.files.some(f => x.paths.some(g => new Glob(g).match(f))) || (pr.labels ?? []).some(l => x.labels.includes(l)) ||
    x.markers.some(m => (pr.title + '\n' + (pr.body ?? '')).includes(m));
}

/** WIN-RECEIPT-RECORD-ARCH: recording guard for `eln land win-receipt record`. An arm64 receipt is never
 *  x64 proof, so an x64-sensitive PR (policy prl.x64_sensitive) must refuse one at record time. */
export function guardReceiptArch(arch: string | undefined, pr: Pick<PrInfo, 'number' | 'files' | 'labels' | 'title' | 'body'>, p = runnerPolicy()): string | undefined {
  if (arch === undefined) return undefined;
  if (arch !== 'arm64' && arch !== 'x86_64') return `--arch must be arm64 or x86_64, got ${JSON.stringify(arch)}`;
  if (arch === 'arm64' && x64Sensitive(pr, p)) {
    return `refusing to record an arm64 receipt for x64-sensitive PR #${pr.number} (policy prl.x64_sensitive) — an arm64 receipt is not x64 proof`;
  }
  return undefined;
}

/** Parallels is the default Windows machine (대표 12-18 · Azure cost) — an x64-sensitive PR never goes to an arm64 VM and waits for
 *  an x64 host instead. Host facts only: tags carry the VM name, base snapshot name and arch · no host literal in code. */
export function pickTarget(hosts: readonly Host[], p: ReturnType<typeof runnerPolicy>, x64: boolean): WinTarget | { reason: 'no-host' | 'x64-wait' } {
  const usable = (h: Host) => (!h.paid || h.paidApproved) && h.health === 'healthy' &&
    (!h.registryHealth || h.registryHealth === 'ready') && /^[a-zA-Z0-9][\w.-]*$/.test(h.host) &&
    ((h.tags ?? []).includes('role:' + p.host_role) || h.roles.some(r => r === p.host_role));
  const name = /^[\w{}][\w .{}-]{0,79}$/;   // «Windows 11» allowed · prlRun quotes every argument
  const vms: WinTarget[] = [];
  const plain: WinTarget[] = [];
  for (const h of hosts) {
    if (!usable(h)) continue;
    const vm = tagValue(h, p.prl.vm_tag), snapshot = tagValue(h, p.prl.snapshot_tag), arch = tagValue(h, 'arch');
    if (vm && snapshot && name.test(vm) && name.test(snapshot)) vms.push({ kind: 'prl', host: h.host, vm, snapshot, arch });
    else if (!h.hq && h.tags?.includes(p.host_tag)) plain.push({ kind: 'ssh', host: h.host, arch });
  }
  // Prefer an explicitly tagged arm64 carrier, preserving census order as the fallback.
  const preferred = vms.find(t => t.arch === 'arm64') ?? vms[0] ?? plain[0];
  if (!preferred) return { reason: 'no-host' };
  if (!x64) return preferred;
  // An x64 row needs a host CONFIRMED x86_64 (arch tag) — unknown arch is not x64 proof, and a VM never is (Apple silicon).
  // None = wait (not a failed attempt): the row stays held for the x64 path.
  return plain.find(t => t.arch === 'x86_64') ?? { reason: 'x64-wait' };
}

/** Classify the PR and select its host against the same policy snapshot. */
export function pickPrTarget(hosts: readonly Host[], p: ReturnType<typeof runnerPolicy>, pr: Parameters<typeof x64Sensitive>[0]) {
  return pickTarget(hosts, p, x64Sensitive(pr, p));
}
