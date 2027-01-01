#!/usr/bin/env bun
// MEMBERS-WATCH — says it when the newest snapshot of the member server's disk is too old, or when its disk runs low.
// Run by graphs/triggers/members-watch.yaml once an hour; numbers in graphs/policies/members-watch.yaml.
//   bun scripts/members/members-watch.ts check --state-dir <dir> [--dry-run]
// A look that fails says nothing about the server: it exits non-zero and the trigger's own failure card speaks.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dir, '..', '..'), HOUR = 3_600_000;

export interface MembersWatchPolicy {
  readonly source: { readonly instance: string; readonly project: string; readonly zone: string; readonly timeout_sec: number };
  readonly snapshot_max_age_hours: number;
  readonly disk_free_warn_gib: number;
  readonly disk_free_stop_gib: number;
  readonly notify: { readonly kind: string; readonly again_after_hours: number };
}
export const loadMembersWatchPolicy = (): MembersWatchPolicy => Bun.YAML.parse(readFileSync(join(REPO, 'graphs/policies/members-watch.yaml'), 'utf8')) as MembersWatchPolicy;

/** `snapshotAt`: when the newest finished snapshot was made; null: there is none. */
export interface MembersLook { readonly snapshotAt: number | null; readonly freeGib: number }
export interface Fault { readonly id: 'snapshot' | 'disk'; readonly text: string }
type Said = Partial<Record<Fault['id'], number>>;

export function faultsOf(look: MembersLook, policy: MembersWatchPolicy, now: number): Fault[] {
  const faults: Fault[] = [], hours = look.snapshotAt === null ? null : Math.floor((now - look.snapshotAt) / HOUR);
  if (hours === null) faults.push({ id: 'snapshot', text: '회원 서버의 디스크 스냅샷이 하나도 없습니다.' });
  else if (hours >= policy.snapshot_max_age_hours) faults.push({ id: 'snapshot', text: `회원 서버의 가장 새 디스크 스냅샷이 ${hours}시간 전 것입니다. 매일 02:45쯤 새로 만들어져야 합니다.` });
  if (look.freeGib < policy.disk_free_warn_gib) faults.push({ id: 'disk', text: `회원 서버 디스크 여유가 ${look.freeGib.toFixed(1)} GiB 입니다. ${policy.disk_free_stop_gib} GiB 아래로 내려가면 회원의 새 파일을 받지 않습니다.` });
  return faults;
}

/** A new fault is said at once, the same one again after a day; a fault that is over is forgotten. */
export function toSay(faults: readonly Fault[], said: Said, againAfterHours: number, now: number): { due: Fault[]; next: Said } {
  const due = faults.filter(({ id }) => now - (said[id] ?? -Infinity) >= againAfterHours * HOUR), next: Said = {};
  for (const fault of faults) next[fault.id] = due.includes(fault) ? now : said[fault.id]!;
  return { due, next };
}

const gcloud = (args: readonly string[], timeoutSec: number): string => {
  const run = spawnSync('gcloud', [...args], { encoding: 'utf8', timeout: timeoutSec * 1000 });
  if (run.status !== 0) throw new Error(`gcloud ${args[1]} failed (rc=${run.status ?? run.signal})`);
  return run.stdout;
};

export function readMembersServer({ source: s }: MembersWatchPolicy, ask = gcloud): MembersLook {
  const newest = ask(['compute', 'snapshots', 'list', '--project', s.project, '--filter', `status=READY AND sourceDisk~/disks/${s.instance}$`,
    '--sort-by', '~creationTimestamp', '--limit', '1', '--format', 'value(creationTimestamp)'], s.timeout_sec).trim();
  const snapshotAt = newest ? Date.parse(newest) : null;
  if (snapshotAt !== null && !Number.isFinite(snapshotAt)) throw new Error('the snapshot list has no readable time');
  const free = Number(/^free (\d+)$/m.exec(ask(['compute', 'ssh', s.instance, '--project', s.project, '--zone', s.zone, '--tunnel-through-iap', '--quiet',
    '--command', 'echo free $(df -B1 --output=avail / | tail -1)'], s.timeout_sec))?.[1] ?? NaN);
  if (!Number.isFinite(free)) throw new Error('the disk of the member server was not read');
  return { snapshotAt, freeGib: free / 2 ** 30 };
}

type Send = (text: string, kind: string) => boolean | Promise<boolean>;
const outbound: Send = async (text, kind) => {
  const module = await import(new URL('../../src/domains/outbound-alert.js', import.meta.url).href) as { sendOutbound: Send };
  return module.sendOutbound(text, kind);
};
export interface WatchDeps { readonly look?: () => MembersLook; readonly send?: Send; readonly now?: () => number }

export async function runCheck(opts: { readonly stateDir: string; readonly dryRun?: boolean }, deps: WatchDeps = {}) {
  const policy = loadMembersWatchPolicy(), now = deps.now?.() ?? Date.now(), path = join(opts.stateDir, 'said.json');
  let said: Said = {};
  try { said = JSON.parse(readFileSync(path, 'utf8')) as Said; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('members-watch: what was said before is unreadable; starting anew'); }
  const look = deps.look ? deps.look() : readMembersServer(policy), faults = faultsOf(look, policy, now), { due, next } = toSay(faults, said, policy.notify.again_after_hours, now);
  if (!opts.dryRun) {
    if (due.length && !await (deps.send ?? outbound)(`[회원 서버] ${due.map(fault => fault.text).join('\n')}`, policy.notify.kind)) throw new Error('the message was not sent');
    mkdirSync(opts.stateDir, { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(next)); renameSync(`${path}.tmp`, path);
  }
  return { look, faults, said: due.length };
}

if (import.meta.main) {
  const argv = process.argv.slice(2), at = argv.indexOf('--state-dir'), stateDir = at >= 0 ? argv[at + 1] : undefined;
  if (argv[0] !== 'check' || !stateDir) { console.error('usage: members-watch.ts check --state-dir <dir> [--dry-run]'); process.exit(2); }
  try {
    const { look, faults, said } = await runCheck({ stateDir, dryRun: argv.includes('--dry-run') });
    console.log(`members-watch snapshot=${look.snapshotAt === null ? 'none' : new Date(look.snapshotAt).toISOString()} freeGib=${look.freeGib.toFixed(1)} faults=${faults.map(fault => fault.id).join(',') || 'none'} said=${said}`);
  } catch (error) {
    const why = error instanceof Error ? error.message : 'unknown';
    console.error(`members-watch result=fail why=${why}`); process.exit(1);
  }
}
