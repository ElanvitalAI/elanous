// HOT-FILE-SPLIT-WIN-RECEIPT-RUNNER — the runner's policy section (graphs/policies/win-real-machine.yaml runner:) and the
// Parallels transport options every caller shares. Split out of win-receipt-runner.ts (behaviour unchanged).
import { winPolicy } from './win-real-machine.js';

export type Limits = Record<'timeout_sec' | 'max_attempts' | 'backoff_sec' | 'tests_per_pr_max', number>;
export type Policy = Limits & {
  limits: Limits; host_role: string; host_tag: string; remote_root: string; shared_modules: string; main_root: string; bun_exe: string;
  archive_exclude: string[]; scene_worlds: string[]; git_buffer_bytes: number; handoff: { ko: string; en: string };
  prl: PrlPolicy;
};
/** WIN-TEST-HOST-PARALLELS-REGISTER: a ledger host that carries a Parallels Windows VM (tags name the VM and its base snapshot). */
export type PrlPolicy = {
  vm_tag: string; snapshot_tag: string; host_share: string; guest_share: string; deny_guest_paths: string[]; pwsh: string; lock_dir: string; lock_ttl_sec: number;
  exec_retry: { tries: number; base_ms: number; max_ms: number }; ready_settle: number;
  prepare: { root: string; snapshot_prefix: string; share_mode: string };
  x64_sensitive: { paths: string[]; labels: string[]; markers: string[] };
};
/** The transport options every Parallels caller uses (CLI scenario · fanout · vm-probe). */
export function prlTransportOptions(p = runnerPolicy()) {
  return { retry: { tries: p.prl.exec_retry.tries, baseMs: p.prl.exec_retry.base_ms, maxMs: p.prl.exec_retry.max_ms },
    settle: p.prl.ready_settle, denyGuestPaths: p.prl.deny_guest_paths, share: { hostShare: p.prl.host_share, guestShare: p.prl.guest_share } };
}
export function runnerPolicy() {
  // winPolicy caches the whole YAML document, including this runner section.
  const policy = winPolicy() as ReturnType<typeof winPolicy> & { runner: Policy };
  const p = { ...policy.runner };
  for (const k of ['timeout_sec', 'max_attempts', 'backoff_sec', 'tests_per_pr_max'] as const) {
    if (!Number.isSafeInteger(p[k]) || !Number.isSafeInteger(p.limits[k]) || p.limits[k] < 1) throw Error('runner policy');
    p[k] = Math.min(p.limits[k], Math.max(1, p[k]));
  }
  if (![p.remote_root, p.shared_modules, p.main_root, p.bun_exe].every(s => /^[A-Za-z]:(?:\/[\w-]+)+(?:\.exe)?$/.test(s)) ||
      !p.archive_exclude.length || !p.scene_worlds.length || !p.host_role || !p.host_tag) throw Error('runner policy');
  const x = p.prl;
  if (!x || ![x.vm_tag, x.snapshot_tag].every(t => /^[a-z][a-z0-9-]{0,30}$/.test(t)) || x.vm_tag === x.snapshot_tag ||
      !/^[\w.-]+(?:\/[\w.-]+)*$/.test(x.host_share) || x.host_share.split('/').some(s => s === '..' || s === '.') ||
      ![x.guest_share, ...(x.deny_guest_paths ?? [])].every(g => /^\\\\[\w.-]+(?:\\[\w.-]+)+$/.test(g)) ||
      !x.deny_guest_paths?.length || !/^[A-Za-z]:(?:\/[\w-]+)+\.exe$/.test(x.pwsh) || !/^[\w.-]+$/.test(x.lock_dir) ||
      !Number.isSafeInteger(x.lock_ttl_sec) || x.lock_ttl_sec < p.timeout_sec + 600 ||
      ![x.exec_retry?.tries, x.exec_retry?.base_ms, x.exec_retry?.max_ms, x.ready_settle].every(n => Number.isSafeInteger(n) && n! >= 0) ||
      x.exec_retry.tries < 1 || x.exec_retry.tries > 10 || x.exec_retry.max_ms > 60_000 || x.ready_settle < 1 || x.ready_settle > 5 ||
      !['paths', 'labels', 'markers'].every(k => Array.isArray(x.x64_sensitive?.[k as 'paths']) &&
        x.x64_sensitive[k as 'paths'].every(v => typeof v === 'string' && v.length))) throw Error('runner policy');
  if (!x.prepare || !/^[A-Za-z]:(?:\/[\w-]+)+$/.test(x.prepare.root) ||
      !/^[a-z][a-z0-9-]{0,20}$/.test(x.prepare.snapshot_prefix) || x.prepare.share_mode !== 'ro') throw Error('carrier prepare policy');
  return p;
}
