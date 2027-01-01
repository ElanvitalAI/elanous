/**
 * Does the program in front of a terminal work on another computer? A path of this computer, typed there, means nothing.
 *
 * Read from one `ps`: the group in front of the shell's terminal. Pure judgement here, one small reader below.
 * Windows names no group in front of a terminal: nobody can tell (null), and the terminal behaves as it always did.
 */
import { execFile } from 'node:child_process';
import { basename } from 'node:path';

const REMOTE = /^(?:ssh|slogin|autossh|mosh|mosh-client|et|telnet)$/;
/** Programs that only start ssh for the person (`gcloud compute ssh`, `sudo ssh`, a script). An editor or an agent that runs an ssh of
 *  its own beside its screen is not one of them: what is pasted there stays on this computer. */
const STARTER = /^(?:sudo|doas|env|sshpass|expect|script|gcloud|aws|sh|bash|zsh|dash|fish|perl|python[\d.]*|Python)$/;

/** `ps -A -o pid=,pgid=,tpgid=,comm=` → true · false · null (the shell is not in the table, or has no terminal). */
export function worksElsewhere(table: string, shell: number): boolean | null {
  const rows = table.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.+?)\s*$/.exec(line);
    return m ? [{ pid: Number(m[1]), group: Number(m[2]), front: Number(m[3]), name: basename(m[4]!).replace(/^-/, '') }] : [];
  });
  const front = rows.find((row) => row.pid === shell)?.front ?? 0;
  if (front <= 0) return null;
  const group = rows.filter((row) => row.group === front);
  const leader = group.find((row) => row.pid === front);
  if (leader && !REMOTE.test(leader.name) && !STARTER.test(leader.name)) return false;
  return group.some((row) => REMOTE.test(row.name));
}

export function readWorksElsewhere(shell: number): Promise<boolean | null> {
  if (shell <= 0 || process.platform === 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,pgid=,tpgid=,comm='], { encoding: 'utf8', timeout: 2_000, maxBuffer: 8 << 20 },
      (error, stdout) => resolve(error ? null : worksElsewhere(stdout, shell)));
  });
}
