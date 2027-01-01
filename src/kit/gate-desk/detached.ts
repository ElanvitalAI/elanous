// POSIX gate hosts already require Perl for remoteSupervisorScript. A kernel lease distinguishes
// a live session from a reboot even after PID reuse. The receipt is immutable across lost reads.
import { spawnSync } from 'node:child_process';
import { checkBox, type CheckBox } from '../../land-graph/check-box.js';
import { loadLandChecksPolicy } from '../../land-graph/land-checks-remote.js';
import { decodeRemoteRun, type GateRemoteRunner, type RemoteRunOutcome, type SshResult } from '../../self-implement/gate-remote.js';
import { parseStepCheckpointsFromStdout, STEP_CHECKPOINT_PREFIX, type PregateStepCheckpoint } from './pregate-step-checkpoints.js';

export interface RemoteHandle {
  host: string;
  id: string;
  ssh: GateRemoteRunner['ssh'];
  timeoutMs: number;
}

function directory(id: string): string {
  if (!/^[a-f0-9]{32}$/u.test(id)) throw new Error('Invalid remote run id');
  return `"${'${ELANOUS_GATE_RUNS_DIR:-$HOME/.elanous/gate-runs}'}/${id}"`;
}

type LaunchPolicy = { keepDays: number; deadlineMs: number; /** absent = the policy's memory box */ box?: CheckBox | null; /** its size for this run */ boxGb?: number };

export function launchScript(id: string, script: string, { keepDays, deadlineMs, boxGb, box = checkBox({ ...loadLandChecksPolicy().slots!, ...(boxGb ? { boxGb } : {}) }) }: LaunchPolicy): string {
  if (!Number.isSafeInteger(deadlineMs)) throw new Error('Invalid launch deadline');
  const delimiter = `END_${id}`;
  return `{
umask 077
d=${directory(id)}
{ mkdir -p "${'${ELANOUS_GATE_RUNS_DIR:-$HOME/.elanous/gate-runs}'}" || exit 1; } &&
# An already-expired arrival leaves a tombstone, without touching an existing run.
# A timely arrival must still pass the atomic deadline check immediately before mkdir.
command perl -MTime::HiRes=time -e 'exit(time * 1000 >= $ARGV[0] ? 2 : 0)' '${deadlineMs}'
initial=$?
if [ "$initial" -eq 2 ]; then
  mkdir "$d" && printf expired > "$d/lease"
  exit 1
fi
[ "$initial" -eq 0 ] || exit 1
perl -MTime::HiRes=time -e 'exit 1 if time * 1000 >= $ARGV[0]; mkdir $ARGV[1] or exit 1' '${deadlineMs}' "$d" &&
cd "$d" || exit 1
cat > run <<'${delimiter}' || exit 1
${script}
${delimiter}
${box ? `cat > box <<'${delimiter}' || exit 1\n${box.program}\n${delimiter}\n` : ''}perl -MPOSIX -MFcntl=:flock -MTime::HiRes=time -e '
  use strict;
  open my $lease, ">>", "lease" or die $!;
  flock($lease, LOCK_EX) or die $!;
  exit 1 if -s $lease || time * 1000 >= $ARGV[2];
  $SIG{HUP} = "IGNORE";
  my $pid = fork(); defined $pid or die $!;
  if ($pid) { print "$ARGV[0]\\n"; exit }
  POSIX::setsid() >= 0 or die $!;
  open STDIN, "<", "/dev/null" or die $!;
  open STDOUT, ">", "stdout" or die $!;
  open STDERR, ">", "stderr" or die $!;
  $SIG{HUP} = "DEFAULT";
  my $start = time;
  my $status = system(${box ? `"sh", "box", ${box.args.map(a => `"${a}"`).join(', ')}, ` : ''}"sh", "run");
  my $rc = $status == -1 || ($status & 127) ? 125 : $status >> 8;
  open my $f, ">", "tmp" or die $!;
  print $f "$rc ", int((time - $start)*1000), "\\n";
  close $f or die $!;
  rename "tmp", "receipt" or die $!;
  unlink "run", "box";
  for my $path (glob("../*/lease")) {
    next unless $path =~ m{^([.][.]/[a-f0-9]{32})/lease$} && -M $path > $ARGV[1];
    my $dir = $1;
    next unless -f "$dir/collected";
    open my $old, "<", $path or next;
    next unless flock($old, LOCK_EX | LOCK_NB);
    unlink map { "$dir/$_" } qw(run box stdout stderr tmp receipt collected lease);
    rmdir $dir;
  }
' '${id}' ${keepDays} ${deadlineMs}
}
`;
}

/** `silent` = the server itself gave no answer (no connection, or none in time). */
export type Pending = { kind: 'pending'; why: string; confirmed?: boolean; silent?: boolean; stepCheckpoints?: readonly PregateStepCheckpoint[] };
export function launchRemote(h: RemoteHandle, script: string, policy: LaunchPolicy): Pending | Extract<RemoteRunOutcome, {kind: 'infra'}> {
  const r = h.ssh(h.host, launchScript(h.id, script, policy), h.timeoutMs);
  // A dropped acknowledgement is ambiguous. The desk saved the id before sending the script.
  if (r.error || r.rc === null || r.rc === 255) return { kind: 'pending', why: 'infra launch acknowledgement lost', silent: true };
  if (r.rc !== 0 || String(r.stdout).trim() !== h.id) return { kind: 'infra', reason: 'remote launch failed' };
  return { kind: 'pending', why: 'launched', confirmed: true };
}

// Only the desk can authorize cleanup, after its terminal row is durable.
export function markCollected(h: RemoteHandle): boolean {
  try {
    const r = h.ssh(h.host, `cd ${directory(h.id)} && test -f receipt && touch collected\n`, h.timeoutMs);
    return r.rc === 0 && !r.error;
  } catch { return false; }
}

export type RunState = 'running' | 'ended';
/** Prints each id whose run still holds its lease (`running`) or left its receipt (`ended`). It only looks: no folder is made and no lease is retired, which
 *  stays with `pollRemote`. */
export function runStatesScript(ids: readonly string[]): string {
  ids.forEach(directory);
  return `cd "${'${ELANOUS_GATE_RUNS_DIR:-$HOME/.elanous/gate-runs}'}" 2>/dev/null || exit 0
perl -MFcntl=:flock -e 'for (@ARGV) { if (-e "$_/receipt") { print "$_ ended\\n"; next } next if !open(my $f, "<", "$_/lease"); print "$_ running\\n" unless flock($f, LOCK_SH | LOCK_NB) }' ${ids.join(' ')}`;
}

// $1 seconds one ssh may take, then host and script in turn. All servers are asked at once; the alarm outlives the exec and ends a stuck ssh.
const ASK_ALL = `s=$1; shift
while [ $# -gt 1 ]; do perl -e 'alarm shift; exec @ARGV' "$s" ssh -n -o BatchMode=yes -o ConnectTimeout=10 "$1" "$2" 2>/dev/null & shift 2; done
wait`;
/** DESK-ASKS-RUNNING-ONCE: which of these runs are surely still at work and which surely ended, with one ssh per server. A missing run and one on a
 *  server that did not answer are not named: a collector looks at those. */
export function runStates(byHost: ReadonlyMap<string, readonly string[]>, sshSec: number, env: NodeJS.ProcessEnv = process.env): Map<string, RunState> {
  const known = new Set([...byHost.values()].flat());
  if (!known.size) return new Map();
  const args = [...byHost].flatMap(([host, ids]) => [host, runStatesScript(ids)]);
  const r = spawnSync('sh', ['-c', ASK_ALL, 'sh', String(sshSec), ...args], { cwd: '/tmp', env, encoding: 'utf8', timeout: (sshSec + 5) * 1000, killSignal: 'SIGKILL' }); // not-policy: the servers' own limit comes first
  return new Map(String(r.stdout ?? '').split('\n').map(l => l.split(' ') as [string, RunState]).filter(([id, state]) => known.has(id) && (state === 'running' || state === 'ended')));
}

export function pollRemote(h: RemoteHandle & { retireMissing: boolean }, head: string): Pending | { kind: 'missing'; stepCheckpoints?: readonly PregateStepCheckpoint[] } | (RemoteRunOutcome & { stepCheckpoints?: readonly PregateStepCheckpoint[] }) {
  // Reserve an absent directory against late mkdir. If mkdir already won, mark the
  // lease under the same lock as launch so even a slow remote clock cannot revive it.
  const script = `{
d=${directory(h.id)}
${h.retireMissing ? 'umask 077; mkdir -p "$d" || exit 1' : 'if [ ! -d "$d" ]; then echo missing; exit; fi'}
cd "$d" || exit 1
perl -MFcntl=:flock -e '
  use strict;
  if (!-e "receipt") {
    open my $f, ">>", "lease" or die $!;
    unless (flock($f, LOCK_EX | LOCK_NB)) {
      print "running\\n";
      if (open my $s, "<", "stdout") {
        while (<$s>) { print if /^${STEP_CHECKPOINT_PREFIX}/; }
      }
      exit;
    }
    unless (-e "receipt") {
      ${h.retireMissing ? 'print $f "expired" or die $!; close $f or die $!;' : ''}
      print "missing\\n";
      if (open my $s, "<", "stdout") { while (<$s>) { print if /^${STEP_CHECKPOINT_PREFIX}/; } }
      exit
    }
  }
  open my $r, "<", "receipt" or die $!;
  $| = 1;
  print scalar(<$r>);
  printf "%d %d\\n", -s "stdout", -s "stderr";
  exec "cat", "stdout", "stderr";
'
}
`;
  let r: SshResult;
  try { r = h.ssh(h.host, script, h.timeoutMs); }
  catch (e) { return { kind: 'pending', why: `infra poll: ${String(e)}` }; }
  const bytes = Buffer.from(r.stdout);
  const header = bytes.subarray(0, 100).toString();
  const retry = { kind: 'pending' as const, why: `infra poll: ${r.error ?? r.rc}` };
  if (r.error || r.rc === null || r.rc === 255) return { ...retry, silent: true };
  if (r.rc !== 0) return retry;
  if (header === 'running\n' || header.startsWith(`running\n${STEP_CHECKPOINT_PREFIX}`)) {
    const stepCheckpoints = parseStepCheckpointsFromStdout(bytes.subarray('running\n'.length).toString('utf8'));
    return { kind: 'pending', why: 'running', confirmed: true, ...(stepCheckpoints.length ? { stepCheckpoints } : {}) };
  }
  if (header === 'missing\n' || header.startsWith(`missing\n${STEP_CHECKPOINT_PREFIX}`)) {
    return { kind: 'missing', stepCheckpoints: parseStepCheckpointsFromStdout(bytes.subarray('missing\n'.length).toString('utf8')) };
  }
  const m = /^(\d+) (\d+)\n(\d+) (\d+)\n/u.exec(header);
  if (!m) return retry;
  const end = m[0].length + Number(m[3]);
  if (end + Number(m[4]) !== bytes.length) return retry;
  const stdout = bytes.subarray(m[0].length, end);
  const outcome = decodeRemoteRun({ rc: Number(m[1]), stdout, stderr: bytes.subarray(end) }, head, h.host, Number(m[2]));
  return { ...outcome, stepCheckpoints: parseStepCheckpointsFromStdout(stdout.toString('utf8')) };
}
