/**
 * Runs a release script inside this user's login session. The release graph ticks from cron, and `security`, `codesign` and the
 * notary tools answer there with the system keychain list: a Developer ID identity that signs in the login session is then
 * CSSMERR_TP_NOT_TRUSTED (0.4.21 · 0.4.23 · the 0.4.24 rehearsal lost the Mac step to this, however often it was read again).
 *
 * The script starts itself again once as a one-shot launchd job in gui/<uid>. The caller waits, passes the output through and
 * returns the job's exit code. The job file holds paths and plain settings only: a secret is read again from the vault by the
 * script. The job's label is one per script, folder and arguments, so launchd itself refuses a second copy.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

export const LOGIN_SESSION = 'Aqua';
/** Set in the job only. A job that is still outside the login session fails instead of starting another. */
export const LOGIN_SESSION_CHILD_ENV = 'ELANOUS_RELEASE_LOGIN_SESSION_CHILD';
const LABEL_PREFIX = 'ai.elanous.release-login';
const SECRET_NAME = /secret|passw|token|key|cred|auth/i;
const PLAIN_ENV = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z]+|ELANOUS_[A-Z0-9_]+)$/;

export interface LaunchctlResult { readonly status: number | null; readonly stdout: string; readonly stderr: string }
export interface LoginSessionDeps {
  readonly launchctl?: (args: string[]) => LaunchctlResult;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly write?: (text: string) => void;
  readonly pollMs?: number;
}
export interface LoginSessionJob {
  readonly name: string; readonly script: string; readonly args: readonly string[]; readonly timeoutMs: number;
  /** Runs right before the job starts, never when a copy already runs: clear what this attempt will write. */
  readonly beforeStart?: () => void;
}
/** Another copy owns the work and its results: the caller must not write over them. */
export class LoginJobBusy extends Error {}

const launchctlRun = (args: string[]): LaunchctlResult => {
  const r = spawnSync('launchctl', args, { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', timeout: 30_000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

/** The launchd session this process runs in: «Aqua» is the login session; cron and SSH answer another name. */
export function currentSession(launchctl: (args: string[]) => LaunchctlResult = launchctlRun): string {
  const r = launchctl(['managername']);
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : 'unknown';
}

/** Settings the job needs, by name. A name that looks like a secret stays behind. */
export function plainEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && PLAIN_ENV.test(entry[0]) && !SECRET_NAME.test(entry[0])));
}

const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const text = (value: string) => `<string>${xml(value)}</string>`;

export function jobPlist(label: string, command: readonly string[], cwd: string, env: Record<string, string>, out: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${text(label)}
<key>ProgramArguments</key><array>${command.map(text).join('')}</array>
<key>WorkingDirectory</key>${text(cwd)}
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key>${text(v)}`).join('')}</dict>
<key>StandardOutPath</key>${text(out)}
<key>StandardErrorPath</key>${text(out)}
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><false/>
</dict></plist>
`;
}

/** Only a recorded end is an end: a job without a pid may be about to start, and launchctl may not answer on a busy Mac. */
export function jobEnded(print: LaunchctlResult): boolean {
  return print.status === 0 && !/^\s*pid = \d+/mu.test(print.stdout) && /^\s*last (?:exit code = -?\d+|terminating signal = )/mu.test(print.stdout);
}
const notLoaded = (print: LaunchctlResult) => print.status !== null && print.status !== 0;
const bootstrapAlreadyExists = (result: LaunchctlResult): boolean =>
  /\b(?:already\s+(?:exists|loaded|bootstrapped|running)|(?:service|job)\s+.+\s+already\s+(?:exists|loaded|running)|duplicate\s+(?:service|job))\b/iu.test(`${result.stdout}\n${result.stderr}`);

/**
 * Returns null when the caller is already where it must be (the login session, or not a Mac) and goes on itself.
 * Otherwise returns the exit code of the job. Throws when there is no login session, a copy is already running, the job ends
 * without an exit code, or the time limit passes: none of these may read as success.
 */
export async function runInLoginSession(job: LoginSessionJob, deps: LoginSessionDeps = {}): Promise<number | null> {
  const env = deps.env ?? process.env;
  if ((deps.platform ?? process.platform) !== 'darwin') return null;
  const launchctl = deps.launchctl ?? launchctlRun;
  const session = currentSession(launchctl);
  if (session === LOGIN_SESSION) return null;
  const refuse = (why: string) => new Error(`Mac signing needs the login session (this one is «${session}»): ${why}`);
  if (env[LOGIN_SESSION_CHILD_ENV]) throw refuse('the job launchd started is still outside it');
  const domain = `gui/${userInfo().uid}`;
  if (launchctl(['print', domain]).status !== 0) throw refuse('nobody is logged in on this Mac');

  const cwd = process.cwd();
  const label = `${LABEL_PREFIX}.${job.name}.${createHash('sha256').update([cwd, job.script, ...job.args].join('\0')).digest('hex').slice(0, 12)}`;
  const target = `${domain}/${label}`;
  const folder = mkdtempSync(join(tmpdir(), 'release-login-'));
  const out = join(folder, 'out.log'), rc = join(folder, 'rc'), plist = join(folder, `${label}.plist`);
  const write = deps.write ?? (chunk => { process.stdout.write(chunk); });
  const pass = tail(out, write);
  let loaded = false;
  const unload = () => { if (loaded) { loaded = false; launchctl(['bootout', target]); } };
  const stopped = (signal: NodeJS.Signals) => { unload(); rmSync(folder, { recursive: true, force: true }); process.exit(signal === 'SIGINT' ? 130 : 143); };
  process.once('SIGTERM', stopped); process.once('SIGINT', stopped);
  try {
    // The shell writes the exit code last, by rename, so half a file is never read as a result.
    const command = ['/bin/sh', '-c', '"$@"; rc=$?; printf %s "$rc" > "$0.part" && mv "$0.part" "$0"; exit "$rc"', rc, process.execPath, job.script, ...job.args];
    writeFileSync(plist, jobPlist(label, command, cwd, { HOME: homedir(), ...plainEnv(env), [LOGIN_SESSION_CHILD_ENV]: '1' }, out), { mode: 0o600 });
    const left = launchctl(['print', target]);
    if (jobEnded(left)) launchctl(['bootout', target]); // the ended job of a caller that was killed
    else if (!notLoaded(left)) throw new LoginJobBusy(refuse(`${label} is already running`).message);
    const boot = launchctl(['bootstrap', domain, plist]);
    if (boot.status !== 0) {
      if (bootstrapAlreadyExists(boot)) throw new LoginJobBusy(refuse(`${label} is already running`).message);
      throw refuse(`launchd did not start ${label} (exit ${boot.status}): ${boot.stderr.trim().slice(0, 200)}`);
    }
    loaded = true;
    job.beforeStart?.();
    const start = launchctl(['kickstart', target]);
    if (start.status !== 0) throw refuse(`launchd did not start ${label} (exit ${start.status}): ${start.stderr.trim().slice(0, 200)}`);
    write(`[login-session] started ${label} from «${session}»\n`);
    const deadline = Date.now() + job.timeoutMs;
    for (let over = 0; !existsSync(rc);) {
      if (Date.now() >= deadline) throw refuse(`${label} passed its ${Math.round(job.timeoutMs / 60_000)} minute limit and was stopped`);
      // More than one round: the code may be written between the two reads of one round.
      const print = launchctl(['print', target]);
      over = jobEnded(print) || notLoaded(print) ? over + 1 : 0;
      if (over > 2) throw refuse(`${label} ended without an exit code`);
      await Bun.sleep(deps.pollMs ?? 2_000);
      pass();
    }
    pass();
    const code = Number(readFileSync(rc, 'utf8') || NaN);
    if (!Number.isInteger(code)) throw refuse(`${label} left an unreadable exit code`);
    write(`[login-session] ${label} exited ${code}\n`);
    return code;
  } finally {
    pass(); unload();
    process.removeListener('SIGTERM', stopped); process.removeListener('SIGINT', stopped);
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Passes on what the job has written since the last call, so the step's log keeps growing while it works. */
function tail(file: string, write: (chunk: string) => void): () => void {
  let at = 0;
  const decoder = new TextDecoder();
  return () => {
    if (!existsSync(file)) return;
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(64 * 1024);
      for (let n = readSync(fd, buffer, 0, buffer.length, at); n > 0; n = readSync(fd, buffer, 0, buffer.length, at)) {
        at += n;
        write(decoder.decode(buffer.subarray(0, n), { stream: true }));
      }
    } finally { closeSync(fd); }
  };
}
