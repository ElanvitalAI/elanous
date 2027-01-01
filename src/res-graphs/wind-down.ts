// FIXED-SERVERS-WIND-DOWN: bring the number of fixed servers down one at a time. A server is closed for new work, finishes what it runs,
// is searched for work that exists nowhere else, and is powered off. The disk stays, so it can be started again. Nothing here deletes.
//
// S: 9 fixed servers run and 5 are wanted. C: the purchase cap only stops buying, and the spot plan would close every surplus server at
// once and power one off while it is still busy. Q: how does the count fall without losing checks or files? A: one durable record of the
// single server on its way out; every step is measured again on each pass, and an unread measurement waits.
// Three faces: observe = <stateRoot>/machine-lifecycle/wind-down.json and its ledger · judge = the queue, the spots' share, the work signal ·
// heal = the server goes back to work when the queue returns, and a person is told once when files hold it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { knobOf } from '../kit/resource-facts/cap-knobs.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { policy } from './machine-lifecycle.js';
import { loadFleet, type SpotDeps, type SpotWorker } from './spot-workers.js';

export interface WindDownDoors {
  /** Registry health of the host. `degraded` stops new work; running work stays. */
  health(host: string, value: 'ready' | 'degraded'): void;
  busy(worker: SpotWorker): Promise<boolean>;
  /** Folders whose work is not on GitHub, from a search begun after `since`. null = it is still running, or it failed. */
  onlyHere(host: string, since: string): Promise<string[] | null>;
  powerOff(worker: SpotWorker): Promise<void>;
  /** Close the fleet and registry rows of a server that is off. */
  close(worker: SpotWorker): void;
}
interface Active { host: string; instanceId: string; since: string; asked?: string; stopping?: true }
interface State { calmSince?: string; seenAt?: string; active?: Active; stopped?: { host: string; instanceId: string; region: string; at: string }[] }

/** Checks waiting for a server, over the lines the policy names. null = a line is unread or old. */
function waiting(d: SpotDeps): number | null {
  const slots = d.stageSlots?.(), names: unknown = policy.wind_down_stages, age = +d.now - Date.parse(slots?.at ?? '');
  if (!Array.isArray(names) || !names.length || !(Math.abs(age) <= d.policy.launchWhen.maxFactAgeMin * 60_000)) return null;
  let sum = 0;
  for (const name of names) {
    const line = slots?.stages?.[name];
    if (!line || line.localUnknown || line.blocked === 'no-signal' || !Number.isSafeInteger(line.queueDepth)) return null;
    sum += line.queueDepth!;
  }
  return sum;
}

/** One pass. Returns the server on its way out, which no other lifecycle step may touch. */
export async function windDown(root: string, d: SpotDeps, hosts: readonly HostFact[], protectedHosts: readonly string[], doors: WindDownDoors, dryRun = false): Promise<string | null> {
  const dir = join(root, 'machine-lifecycle'), file = join(dir, 'wind-down.json'), now = +d.now, at = d.now.toISOString();
  const state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const value = (key: string) => opsNumber('machine-lifecycle.yaml#wind_down_' + key, root);
  const target = value('to'), quietMs = value('quiet_min') * 60_000;
  if (dryRun || (target < 1 && !state.active)) return state.active?.host ?? null;
  mkdirSync(dir, { recursive: true });
  const save = () => { writeFileSync(file + '.tmp', JSON.stringify(state)); renameSync(file + '.tmp', file); };
  const log = (step: string, host: string, why: string) => appendFileSync(join(dir, 'ledger.jsonl'), JSON.stringify({ at, actor: 'GUARDIAN', old: host, fresh: '', reason: 'wind-down', step, outcome: why }) + '\n');

  // The line must be short for the whole window, on passes that really ran. A gap in the passes starts the window again.
  const queue = waiting(d), gap = now - Date.parse(state.seenAt ?? '');
  const calm = queue !== null && queue <= value('queue_max');
  if (!calm || !(gap >= 0 && gap <= quietMs / 2)) delete state.calmSince;
  if (calm) state.calmSince ??= at;
  state.seenAt = at;
  const calmFor = state.calmSince ? now - Date.parse(state.calmSince) : -1;

  const fixed = loadFleet(d.root).workers.filter(w => w.fixed && w.market !== 'spot' && w.instanceId && !w.endedAt);
  const fact = (host: string) => hosts.find(h => h.host === host);
  const working = (host: string) => fact(host)?.registryHealth === 'ready';
  const order = (host: string) => knobOf(fact(host), 'wind_down_order') ?? 0;
  const eligible = (w: SpotWorker) => {
    const h = fact(w.host);
    // Only a server a person put in the order may go, and enough working servers must remain without it.
    return !!h && h.paidApproved && !h.hq && !protectedHosts.includes(w.host) && w.provider === 'aws' && order(w.host) > 0
      && fixed.filter(x => x.host !== w.host && working(x.host)).length >= target;
  };

  if (!state.active) {
    const next = fixed.filter(w => w.state === 'ready' && working(w.host) && eligible(w)).sort((a, b) => order(a.host) - order(b.host) || a.host.localeCompare(b.host))[0];
    const jobs = d.deskJobs?.();
    if (next && fixed.length > target && calmFor >= quietMs && jobs) {
      const spots = new Set(hosts.filter(h => h.preemptible).map(h => h.host));
      const done = jobs.filter(j => j.status === 'done' && now - Date.parse(j.endedAt ?? '') <= quietMs).map(j => j.host ?? j.runner?.host ?? '');
      const share = done.filter(h => h === next.host).length, onSpots = done.filter(h => spots.has(h)).length;
      if (onSpots > 0 && onSpots >= share) {
        state.active = { host: next.host, instanceId: next.instanceId!, since: at };
        save(); // before the effect: a crash here is resumed, never forgotten
        doors.health(next.host, 'degraded');
        log('hold', next.host, `waiting ${queue} · finished here ${share} · on spots ${onSpots}`);
      }
    }
    save();
    return state.active?.host ?? null;
  }

  const active = state.active, worker = fixed.find(w => w.host === active.host && w.instanceId === active.instanceId);
  if (!worker) { log('gone', active.host, 'no longer in the fleet'); delete state.active; save(); return null; }
  if (!active.stopping) {
    if (target < 1 || !calm || !eligible(worker)) {
      doors.health(active.host, 'ready');
      log('give-back', active.host, target < 1 ? 'switched off' : !calm ? `waiting ${queue ?? 'unmeasured'}` : 'too few working servers, or taken out of the order');
      delete state.active; delete state.calmSince; save();
      return null;
    }
    if (working(active.host)) doors.health(active.host, 'degraded'); // the first write failed, or something opened it
    // The line stayed short for a whole window without this server: its share really went elsewhere.
    const wait = now - Date.parse(active.since) < quietMs ? 'proving the line stays short' : await doors.busy(worker) ? 'finishing its work' : '';
    if (wait) { save(); return active.host; }
    const files = await doors.onlyHere(active.host, active.since);
    if (files === null) { log('files', active.host, 'the search is not finished'); save(); return active.host; }
    // Acknowledging a list does not make an ordinary file durable off-host.
    // Until an encrypted backup has been verified, never allow that override for files.
    if (files.some(f => f.startsWith('FILE ') || f.startsWith('UNREADABLE ')) || (files.length && knobOf(fact(active.host), 'wind_down_files_read') !== 1)) {
      if (!active.asked) {
        d.askOp?.('wind-down:' + active.host, `${active.host} is ready to be powered off, but ${files.length} folder(s) hold work that is not on GitHub: ${files.slice(0, 8).join(', ')}. `
          + `The disk is kept, but a start empties /tmp. Ordinary files require a verified off-host backup; acknowledgement alone cannot clear them.`);
        log('files', active.host, files.slice(0, 50).join(', ')); active.asked = at;
      }
      save();
      return active.host;
    }
    if (await doors.busy(worker)) { save(); return active.host; } // the search takes minutes
    active.stopping = true; save();
  }
  await doors.powerOff(worker); // throws when unverified: the next pass tries again
  doors.close(worker);
  (state.stopped ??= []).push({ host: worker.host, instanceId: worker.instanceId!, region: worker.region, at });
  log('power-off', worker.host, 'off · disk kept');
  delete state.active; delete state.calmSince; // the next server waits for a new quiet window
  save();
  return worker.host;
}

/** The server on its way out as last recorded, for a pass whose wind-down failed. */
export function windDownHost(root: string): string | null {
  const file = join(root, 'machine-lifecycle/wind-down.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as State).active?.host ?? null : null;
}

/** Runs on the server. A checkout counts when it has unsaved changes, a stash, or commits on no remote branch; a bare repository counts by its
 *  branches. The walk goes no deeper than a checkout: its own worktrees are asked from it, and a repository inside it shows as a new folder.
 *  (12-23: a search through every folder of 1,700 checkouts was not done in two minutes.)
 *  A repository in a temporary folder that never had a remote was made by a test.
 *  The last line proves the search finished. */
export const ONLY_HERE = String.raw`export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1; L=$(mktemp) || exit 3; shopt -s nullglob dotglob; T=$((SECONDS+1800))
walk() { local d; for d in "$1"/*/; do d=${'$'}{d%/}; [ -L "$d" ] && continue; [ $SECONDS -lt $T ] || return 4
case ${'$'}{d##*/} in node_modules|.git) continue;; esac
if [ -e "$d/.git" ] || [ -f "$d/HEAD" -a -d "$d/objects" -a -d "$d/refs" ]; then printf '%s\n' "$d" >>"$L"; elif [ $2 -gt 1 ]; then walk "$d" $(($2-1)) || return 4; fi; done; }
roots=("$HOME" /tmp /var/tmp /mnt /data /srv)
for p in "${'$'}{roots[@]}"; do [ -d "$p" ] || continue; walk "$p" 7 || { rm -f "$L"; exit 4; }; done
while IFS= read -r w; do git -C "$w" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p'; printf '%s\n' "$w"; done <"$L" | sort -u >"$L.all"
one() { local w=$1 why= bare s c; [ -d "$w" ] || return 0
case $w in /tmp/*|/var/tmp/*) s=$w/.git/config; [ -e "$w/.git" ] || s=$w/config; [ ! -f "$s" ] || grep -q '^\[remote' "$s" || return 0;; esac
bare=$(git -C "$w" rev-parse --is-bare-repository 2>/dev/null)
if [ "$bare" != true ]; then s=$(timeout 600 git -C "$w" status --porcelain 2>/dev/null) || why=unreadable; [ -n "$s" ] && why=changes
git -C "$w" rev-parse -q --verify HEAD >/dev/null 2>&1 || why=unreadable; fi
if [ "$bare" = true ] || [ -d "$w/.git" ]; then git -C "$w" rev-parse -q --verify refs/stash >/dev/null 2>&1 && why=stash; set -- --branches; else set --; fi
[ "$bare" = true ] || set -- HEAD "$@"
c=$(timeout 60 git -C "$w" log --format=%h -1 "$@" --not --remotes 2>/dev/null) || why=unreadable
[ -n "$c" ] && why=commits; [ -z "$why" ] || printf 'ONLY\t%s\t%s\n' "$why" "$w"; }
export -f one; tr '\n' '\0' <"$L.all" | xargs -0 -r -n1 -P8 bash -c 'one "$1"' _ || exit 5
# Repository contents are handled by the repository check above, including its worktrees.
mapfile -t repos <"$L.all"
for p in "${'$'}{roots[@]}"; do
  [ -d "$p" ] || continue
  : >"$L.errors"
  find "$p" \( -name .git -o -name node_modules -o -path "$HOME/.elanous/wind-down" -o -path "$L" -o -path "$L.all" -o -path "$L.files" -o -path "$L.errors" \) -prune -o ! -readable -fprintf "$L.errors" 'ERROR\tunreadable\t%p\n' -prune -o -type f -print0 >"$L.files" || printf 'ERROR\tunreadable\t%s\n' "$p" >>"$L.errors"
  cat "$L.errors" || exit 6
  while IFS= read -r -d '' f; do
    in_repo=; for repo in "${'$'}{repos[@]}"; do case "$f" in "$repo"/*) in_repo=1; break;; esac; done
    [ -z "$in_repo" ] || continue
    case "$f" in *$'\n'*|*$'\t'*) echo 'FAILED: unsupported filename' >&2; exit 7;; esac
    size=$(stat -c %s -- "$f") || { echo "FAILED stat: $f" >&2; exit 8; }
    printf 'FILE\t%s\t%s\n' "$size" "$f"
  done <"$L.files"
done
rm -f "$L" "$L.all" "$L.files" "$L.errors"; echo SEARCHED`;
/** The search outlives one pass: a cold disk needs an hour for a few hundred checkouts (12-23: 3,000 reads a second). The first call for a
 *  closing time starts it on the server by itself; a later one brings its answer. A run that died without an answer is started again. */
export const askOnlyHere = (since: string): string => `K=$HOME/.elanous/wind-down/files-v1-${since.replace(/[^0-9]/gu, '')}; mkdir -p "$K"
exec 9>"$K/lock"; flock -n 9 || exit 4
[ -f "$K/done" ] && { cat "$K/out" || exit 5; rm -f "$K/done" "$K/out"; exit 0; }
cat >"$K/search.sh" <<'SEARCH'
${ONLY_HERE}
SEARCH
nohup nice bash -c 'bash "$1/search.sh" >"$1/out" 2>"$1/err" && touch "$1/done"' _ "$K" >/dev/null 2>&1 </dev/null & exit 4`;
export function readOnlyHere(r: { status: number | null; stdout: string }): string[] | null {
  const lines = r.stdout.trim().split('\n');
  if (r.status !== 0 || lines.at(-1) !== 'SEARCHED') return null;
  const validateOnly = (line: string): string[] | null => {
    const files: string[] = [];
    const [tag, why, path, ...extra] = line.split('\t');
    if (tag !== 'ONLY' || !why || !path || extra.length || !['changes', 'commits', 'stash', 'unreadable'].includes(why)) return null;
    files.push(`${path} (${why})`);
    return files;
  };
  const found: string[] = [];
  for (const line of lines.slice(0, -1)) {
    const fields = line.split('\t');
    if (fields.length !== 3) return null;
    const [tag, why, path] = fields;
    if (!path || !path.startsWith('/')) return null;
    if (tag === 'ONLY' && !validateOnly(line)) return null;
    if (tag === 'ONLY' && ['changes', 'commits', 'stash', 'unreadable'].includes(why!)) found.push(`${path} (${why})`);
    else if (tag === 'FILE' && /^(0|[1-9][0-9]*)$/u.test(why!)) found.push(`FILE ${path} (${why} bytes)`);
    else if (tag === 'ERROR' && why === 'unreadable') found.push(`UNREADABLE ${path}`);
    else return null;
  }
  return found;
}

/** Power off one verified on-demand server. Its disks stay. A spot, a machine with a temporary local disk or another server's id is refused. */
export async function powerOffAws(run: (bin: string, ...args: string[]) => Promise<string>, w: Pick<SpotWorker, 'host' | 'instanceId' | 'region'>): Promise<void> {
  const ec2 = async (...args: string[]) => JSON.parse(await run('aws', 'ec2', ...args, '--region', w.region, '--output', 'json') || '{}');
  const vm = (await ec2('describe-instances', '--instance-ids', w.instanceId!)).Reservations?.[0]?.Instances?.[0];
  const tag = vm?.Tags?.find((t: { Key: string }) => t.Key === 'elanous-host')?.Value;
  if (vm?.InstanceId !== w.instanceId || tag !== w.host || vm.InstanceLifecycle) throw Error('Not this fixed server');
  if (vm.State?.Name === 'stopped') return;
  if (vm.State?.Name === 'running') {
    if (!vm.BlockDeviceMappings?.length || vm.BlockDeviceMappings.some((b: { Ebs?: unknown }) => !b.Ebs)) throw Error('A disk would not survive');
    const type = (await ec2('describe-instance-types', '--instance-types', vm.InstanceType)).InstanceTypes?.[0];
    if (type?.InstanceStorageSupported !== false) throw Error('A temporary local disk would be lost');
    await ec2('stop-instances', '--instance-ids', w.instanceId!);
  } else if (vm.State?.Name !== 'stopping') throw Error('Unexpected state ' + vm.State?.Name);
  await run('aws', 'ec2', 'wait', 'instance-stopped', '--instance-ids', w.instanceId!, '--region', w.region);
}
