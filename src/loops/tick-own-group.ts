/**
 * TICK-OWN-CPU-GROUP — starts one trigger run as its own launchd job.
 *
 * macOS shares the CPU between launchd jobs first and between the processes of one job second. Every tick is a child of the one scheduler
 * job, so a watch of a few seconds shared that job's part with some hundred other processes: on 12-23, at HQ load 78 to 95, the watch for
 * reclaimed spots got 4 s of CPU in 45 s and asked none of 26 machines, while the same program in a job of its own was loaded in 0.9 s.
 * Measured apart on an idle Mac: the same work took 2.2 s inside a crowded job and 0.3 to 0.5 s in its own.
 *
 * The job ends with the run (no KeepAlive) and holds paths and plain settings only: a name that looks like a secret stays behind.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { psProcessStartMs } from '../process/ps-start.js';

export interface OwnGroupCommand { command: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }
export interface OwnGroupDeps {
  launchctl?: (args: string[]) => { status: number | null; stdout: string; stderr: string };
  startMs?: (pid: number) => number | null;
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => Promise<void>;
}

const SECRET_NAME = /secret|passw|token|key|cred|auth/i;
const PLAIN_ENV = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|TZ|LC_[A-Z]+|(?:ELANOUS|ELN)_[A-Z0-9_]+)$/;
export const plainTickEnv = (env: NodeJS.ProcessEnv): Record<string, string> => Object.fromEntries(Object.entries(env)
  .filter((entry): entry is [string, string] => entry[1] !== undefined && PLAIN_ENV.test(entry[0]) && !SECRET_NAME.test(entry[0])));

const text = (value: string) => `<string>${value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</string>`;
const plist = (label: string, c: OwnGroupCommand) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${text(label)}
<key>ProgramArguments</key><array>${[c.command, ...c.args].map(text).join('')}</array>
<key>WorkingDirectory</key>${text(c.cwd)}
<key>EnvironmentVariables</key><dict>${Object.entries({ HOME: homedir(), ...plainTickEnv(c.env) }).map(([k, v]) => `<key>${k}</key>${text(v)}`).join('')}</dict>
<key>ProcessType</key><string>Interactive</string>
<key>AbandonProcessGroup</key><true/>
<key>RunAtLoad</key><true/>
</dict></plist>
`;

const pidOf = (out: string) => Number(/^\s*pid = (\d+)/mu.exec(out)?.[1] ?? 0);

/**
 * Starts the command as the job of `name` and returns its process. A string says why it was not started: nothing of it runs and the caller
 * starts it the ordinary way. Throws when launchd may hold the job and does not say so: a second start could run the same round twice.
 */
export async function startInOwnGroup(name: string, c: OwnGroupCommand, deps: OwnGroupDeps = {}): Promise<{ pid: number; pidStartedAt: string } | string> {
  if ((deps.platform ?? process.platform) !== 'darwin') return 'not a Mac';
  const launchctl = deps.launchctl ?? (args => {
    const r = spawnSync('launchctl', args, { encoding: 'utf8', timeout: 5_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  });
  const domain = `gui/${userInfo().uid}`;
  // One job per graph and state folder: another universe on this Mac never meets it.
  const label = `ai.elanous.tick.${name.replace(/[^a-zA-Z0-9.-]/gu, '-')}.${createHash('sha256').update(c.env.ELANOUS_STATE_DIR ?? '').digest('hex').slice(0, 8)}`;
  const target = `${domain}/${label}`;
  const before = launchctl(['print', target]);
  if (before.status === null) return 'launchctl did not answer';
  if (before.status === 0) {
    if (pidOf(before.stdout)) return 'its last run is still in the job';
    launchctl(['bootout', target]); // the job of the run before, ended
  }
  const folder = mkdtempSync(join(tmpdir(), 'tick-job-'));
  try {
    const file = join(folder, `${label}.plist`);
    writeFileSync(file, plist(label, c), { mode: 0o600 });
    const boot = launchctl(['bootstrap', domain, file]);
    const why = boot.stderr.trim().slice(0, 160) || `exit ${boot.status}`;
    // Whatever bootstrap answered, the job itself is asked: it may have started although the answer was late or an error.
    for (let i = 0; i < 40; i++) {
      const job = launchctl(['print', target]);
      const pid = job.status === 0 ? pidOf(job.stdout) : 0;
      if (pid > 1) return { pid, pidStartedAt: new Date((deps.startMs ?? psProcessStartMs)(pid) ?? Date.now()).toISOString() };
      if (boot.status !== 0 && job.status !== null && job.status !== 0) return `launchd refused the job: ${why}`;
      await (deps.sleep ?? Bun.sleep)(50);
    }
    launchctl(['bootout', target]);
    const gone = launchctl(['print', target]);
    if (gone.status !== null && gone.status !== 0) return 'launchd took the job and showed no process';
    throw new Error(`launchd may still hold ${label}: the run is not started a second time`);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
