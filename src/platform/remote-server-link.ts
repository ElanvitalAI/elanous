// ADD-A-SERVER-OVER-SSH — one link from this computer to Elanous on a server the person can reach with ssh.
// look → install if missing → start → one short token over ssh → `ssh -L` from this computer's own 127.0.0.1 to a door of our own on the server,
// which lets nothing pass to Elanous there without the key of this link: other programs of this computer reach the port, but not the server.
// Every ssh belongs to the link: a run ends by itself, and the tunnel lives on this program's open pipe, so it ends with the program even
// when that is killed. The person's ssh settings are used as they are and never written; a question of ssh is never answered here.
import { createHash, randomBytes } from 'node:crypto';
import { execFile, spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { closeSync, createReadStream, mkdtempSync, openSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policy from '../../graphs/policies/desktop-remote-server.yaml';
import firstRun from '../../graphs/policies/desktop-first-run.yaml';
import { isSshTarget } from '../maturity/ssh-launchers.js';
import { serverKeyOptions } from './remote-server-key.js';
import { DOOR_HEADER, PLACE_LINE, serverScript, takePackage } from './remote-server-script.js';

export type PlaceStep = 'check' | 'install' | 'start' | 'connect';
export type PlaceProblem = 'no-ssh' | 'name' | 'host-key' | 'host-changed' | 'sign-in' | 'key-open' | 'unreachable' | 'not-posix' | 'tool' | 'disk' | 'sent' | 'bun' | 'parts' | 'install'
  | 'release' | 'start' | 'old' | 'token' | 'forward' | 'busy';
export type PlaceState =
  | { readonly phase: 'idle' | 'ended' }
  | { readonly phase: 'working'; readonly step: PlaceStep; readonly skipped: readonly PlaceStep[]; readonly percent?: number; /** The app's package is on its way there. */ readonly sending?: boolean }
  | { readonly phase: 'up'; readonly origin: string }
  /** The connection broke; it is trying again by itself. */
  | { readonly phase: 'away'; readonly origin: string; /** The server answers, Elanous on it does not run. */ readonly stopped?: true }
  /** `raw` = the last lines the program or the server said; shown only under «What the server said». */
  | { readonly phase: 'problem'; readonly why: PlaceProblem; readonly detail?: string; readonly raw?: string };

/** What the server said about itself while the link was made. */
export interface PlaceFacts { readonly os: string; readonly version: string; /** The person's name there, when a sign-out there stops the service. */ readonly lingerOff?: string; readonly keptNo?: true; readonly clockOffMinutes?: number;
  /** Which of the two is the older release; none = the same, or not known. */ readonly behind?: 'server' | 'app' }
/** What a new start of Elanous there would end. */
export interface PlaceWork { readonly terminals: number; readonly programs: number }

export interface PlacePorts {
  /** null = this computer has no ssh. */
  readonly ssh: string | null;
  /** This app's own version: a server gets the same one. */
  readonly appVersion?: string;
  /** This app's own package for a server, as it lies in the signed app · null = this build carries none. */
  readonly serverPackage?: () => string | null;
  /** The key this app made for a server, when the person wanted one · null = none. */
  readonly keyFile?: (server: string) => string | null;
  readonly spawn?: typeof nodeSpawn;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly freePort?: () => Promise<number>;
  readonly now?: () => number;
  /** Counts of what happened, never a name, an address or a token. */
  readonly log?: (event: string, data: Readonly<Record<string, string | number | boolean>>) => void;
}

const SCRIPT = serverScript();
const INSTALL_MARKS = firstRun.desktop_first_run.installer.progress
  .map(({ match, percent }: { readonly match: string; readonly percent: number }) => ({ match: new RegExp(match, 'iu'), percent })) as readonly { readonly match: RegExp; readonly percent: number }[];

/** What the server can say about the package, as our reasons. */
const INSTALL_FAULTS = ['tool', 'release', 'disk', 'sent', 'bun', 'parts'] as const;

/** Fixed for every ssh of a link: it answers no question, passes on no agent, runs no command of the settings besides its own. */
export const SSH_OPTIONS: readonly string[] = ['BatchMode=yes', `ConnectTimeout=${policy.ssh.connect_timeout_s}`, `ServerAliveInterval=${policy.ssh.alive_interval_s}`,
  `ServerAliveCountMax=${policy.ssh.alive_count}`, 'ForwardAgent=no', 'ForwardX11=no', 'PermitLocalCommand=no', 'RemoteCommand=none', 'RequestTTY=no', 'ControlMaster=no', 'ControlPath=none']
  .flatMap((option) => ['-o', option]);

const freeLocalPort = (): Promise<number> => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); });
});

/** What ssh itself said, as one of our reasons. OpenSSH is not translated: these are its own words. */
export function sshProblem(stderr: string): PlaceProblem {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/u.test(stderr)) return 'host-changed';
  if (/Host key verification failed|No .* host key is known/u.test(stderr)) return 'host-key';
  if (/UNPROTECTED PRIVATE KEY FILE|bad permissions/iu.test(stderr)) return 'key-open';
  if (/Permission denied|Too many authentication failures|No supported authentication|passphrase/iu.test(stderr)) return 'sign-in';
  if (/administratively prohibited|forwarding (?:is )?(?:disabled|not permitted)/iu.test(stderr)) return 'forward';
  return 'unreachable';
}

/** Where that name leads, by ssh's own reading of the person's settings. No connection is made. */
export const serverAddress = (ssh: string, name: string): Promise<string> => new Promise((resolve, reject) => {
  if (!isSshTarget(name)) { reject(new Error('name')); return; }
  execFile(ssh, ['-G', '--', name], { timeout: policy.timeouts.answer_ms, windowsHide: true }, (error, text) => {
    const host = /^hostname (\S+)$/mu.exec(text)?.[1];
    if (error || !host) reject(error ?? new Error('no address')); else resolve(host);
  }).stdin?.end();
});

/** ssh said which ways in there are left: a password, or a question that is answered like one. */
export const takesPassword = (raw: string | undefined): boolean => /Permission denied \([^)]*(?:password|keyboard-interactive)/u.test(raw ?? '');

/** true = a is older than b. A pre-release of the same version counts as that version: our own test builds must open. */
export function olderVersion(a: string, b: string): boolean {
  const parts = (text: string): number[] | null => { const at = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(text); return at ? [Number(at[1]), Number(at[2]), Number(at[3])] : null; };
  const x = parts(a), y = parts(b);
  if (!x || !y) return !x;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
}

/** Which side has the older release. A test build is updated by those who build it: nothing is offered from it or for it. */
export function versionGap(server: string, app: string | undefined): 'server' | 'app' | null {
  if (!app || !release(app) || !release(server) || [app, server].some((version) => /^v?\d+\.\d+\.\d+-/u.test(version))) return null;
  return olderVersion(server, app) ? 'server' : olderVersion(app, server) ? 'app' : null;
}
const release = (version: string | undefined): string | null => /^v?(\d+\.\d+\.\d+)/u.exec(version ?? '')?.[1] ?? null;

interface Said { readonly code: number; readonly stderr: string; readonly text: string; readonly rows: ReadonlyArray<readonly string[]> }
class Problem extends Error { constructor(readonly why: PlaceProblem, readonly detail?: string, readonly raw?: string) { super(why); } }
/** The link was ended or started anew while this was under way. */
class Superseded extends Error {}

export class RemoteServerLink {
  state: PlaceState = { phase: 'idle' };
  facts: PlaceFacts | null = null;
  private readonly children = new Set<ChildProcessWithoutNullStreams>();
  private readonly waits = new Set<() => void>();
  private tunnel: ChildProcessWithoutNullStreams | null = null;
  private token: { readonly value: string; readonly id: string; readonly endsAt: number } | null = null;
  /** Opens the door at the server's end; made anew for every tunnel, in memory only. The server gets its hash. */
  private key = '';
  private localPort = 0;
  private serverPort = 0;
  private turn = 0;
  private renewal?: ReturnType<typeof setTimeout>;
  private back: Promise<void> | null = null;
  private skipPause: (() => void) | null = null;

  constructor(readonly name: string, /** Names this computer in the server's own token list. */ private readonly label: string, private readonly ports: PlacePorts, private readonly changed: (state: PlaceState) => void = () => undefined) {}

  /** The token goes out only while our own ssh holds the port: in a break another program could be listening there. */
  bearer(): string | null { return this.state.phase === 'up' && this.token && this.token.endsAt > this.now() ? this.token.value : null; }
  /** For every request to the server's address, the page's own frames too: who asks is for the server to judge, that it is this app is for the door. */
  door(): { readonly name: string; readonly value: string } | null { return this.state.phase === 'up' && this.key ? { name: DOOR_HEADER, value: this.key } : null; }
  isUp(): boolean { return this.state.phase === 'up'; }
  running(): number { return this.children.size; }

  /** From nothing to the server's page. Never throws: the state says how it went. */
  async connect(options: { readonly update?: boolean } = {}): Promise<PlaceState> {
    const turn = this.begin();
    try {
      if (!isSshTarget(this.name)) throw new Problem('name');
      if (!this.ports.ssh) throw new Problem('no-ssh');
      await this.prepare(turn, options.update === true);
      const skipped = this.state.phase === 'working' ? this.state.skipped : [];
      this.set(turn, { phase: 'working', step: 'connect', skipped });
      await Promise.all([this.takeToken(turn, true), this.openTunnel(turn)]);
      const answer = await this.ask('/v1/sessions/store');
      if (turn !== this.turn) throw new Superseded();
      if (answer === null) throw new Problem('forward');
      if (answer === 401 || answer === 403) throw new Problem('token');
      this.up(turn);
    } catch (error) { await this.stopWith(turn, error); }
    return this.state;
  }

  /** The computer woke up or the network is back: do not wait for ssh to notice. */
  async wake(/** «Try again» of the person: what is not running there may be started now. */ pressed = true): Promise<void> {
    if (this.state.phase === 'away') { this.pressed ||= pressed; this.skipPause?.(); return; }
    if (this.state.phase !== 'up') return;
    const turn = this.turn;
    if (await this.ask('/v1/health', policy.timeouts.answer_ms / 2) !== null || turn !== this.turn) return;
    this.tunnel?.kill();
  }

  private pressed = false;
  private looking = false;
  /** A request of the page came to nothing. Is the program there gone (it stopped, or starts anew), while ssh holds? One that is only slow is
   *  left alone: its terminals and answers go on over this way. */
  async look(): Promise<void> {
    if (this.state.phase !== 'up' || this.looking) return;
    const turn = this.turn;
    this.looking = true;
    try {
      const alive = await (this.ports.fetch ?? fetch)(`${this.origin()}/v1/health`, { headers: { [DOOR_HEADER]: this.key }, redirect: 'error', signal: AbortSignal.timeout(policy.timeouts.answer_ms) })
        .then(async (answer) => { await answer.body?.cancel(); return true; }, (error: unknown) => (error as { name?: string } | null)?.name === 'TimeoutError');
      if (!alive && turn === this.turn && this.state.phase === 'up') this.tunnel?.kill();
    } finally { this.looking = false; }
  }

  private checked = 0;
  /** The page got a «no»: one screen's own answer, or the token is gone at the server. Then a new one is asked for over ssh. */
  async checkToken(): Promise<void> {
    if (this.state.phase !== 'up' || this.now() - this.checked < policy.timeouts.answer_ms) return;
    this.checked = this.now();
    const turn = this.turn;
    if (await this.ask('/v1/sessions/store') === 401 && turn === this.turn) await this.takeToken(turn, false).catch(() => undefined);
  }

  /** Does ssh come in without a question now? Used while the person answers it in a terminal. */
  async answers(): Promise<true | PlaceProblem | null> {
    if (!this.ports.ssh || !isSshTarget(this.name)) return null;
    try { return has(await this.run('hello', [], policy.timeouts.probe_ms), 'done') || null; } catch (error) { return error instanceof Problem ? error.why : null; }
  }

  /** true = the server says that no AI is chosen, keyed or signed in there. Anything else, also «not known», is no reason to bother the person. */
  async lacksAi(): Promise<boolean> {
    const token = this.bearer();
    if (this.state.phase !== 'up' || !token) return false;
    try {
      const answer = await (this.ports.fetch ?? fetch)(`${this.state.origin}/v1/setup/llm-providers`, { headers: { authorization: `Bearer ${token}`, [DOOR_HEADER]: this.key }, redirect: 'error', signal: AbortSignal.timeout(policy.timeouts.answer_ms) });
      const seen = await answer.json() as { activeProvider?: string; providers?: Array<{ hasSavedKey?: boolean }> };
      if (!answer.ok || !['auto', '(unset)'].includes(seen.activeProvider ?? '') || seen.providers?.some((one) => one.hasSavedKey)) return false;
      return (await this.run('ai', [], policy.timeouts.ai_ms)).rows.some(([key, value]) => key === 'ai' && value === 'none');
    } catch { return false; }
  }

  /** What a new start of Elanous there would end · null = not measured, which counts as work. */
  async work(): Promise<PlaceWork | null> {
    try {
      const row = (await this.run('work', [], policy.timeouts.probe_ms)).rows.find(([key]) => key === 'work');
      const [terminals, programs] = [Number(row?.[1]), Number(row?.[2])];
      return Number.isInteger(terminals) && Number.isInteger(programs) ? { terminals, programs } : null;
    } catch { return null; }
  }

  /** The server gets the app's version while the link stays: the new files first, then one new start there. null = done · 'gone' = the link ended meanwhile. */
  async match(progress: (percent: number, sending: boolean) => void): Promise<PlaceProblem | 'gone' | 'stopped' | null> {
    const turn = this.turn;
    if (this.state.phase !== 'up') return 'gone';
    try {
      await this.install((percent, sending) => { if (turn === this.turn) progress(percent, sending); });
      if (turn !== this.turn) return 'gone';
      const seen = await this.run('restart', [], policy.timeouts.start_ms);
      if (turn !== this.turn) return 'gone';
      const port = Number(one(seen, 'port')), version = one(seen, 'version') ?? '';
      if (has(seen, 'fail') || !port || port > 65_535 || versionGap(version, this.ports.appVersion)) throw new Problem('start', undefined, tail(seen));
      const { behind: _was, ...facts } = this.facts!;
      this.facts = { ...facts, version };
      // Another port there, or no answer yet: the way is made anew, as after a break.
      const moved = port !== this.serverPort;
      this.serverPort = port;
      if (moved || await this.ask('/v1/sessions/store') === null) await this.wayAnew();
      return turn === this.turn ? null : 'gone';
    } catch (error) {
      this.clearHalf();
      // Whatever went wrong after the stop there: the way back starts it again. A link that still answers is left alone.
      if (turn === this.turn && this.state.phase === 'up' && await this.ask('/v1/sessions/store') === null) await this.wayAnew();
      const why = error instanceof Problem ? error.why : 'start';
      this.log('match-failed', { why });
      return turn !== this.turn ? 'gone' : this.stopped ? 'stopped' : why;
    }
  }

  /** The person stops the sending of the package. What runs there, and the link, stay as they are. */
  stopSending(): void { if (this.sending) { this.stopped = true; this.sending.kill(); } }
  private sending: ChildProcessWithoutNullStreams | null = null;
  private stopped = false;

  /** The server takes the line with this public key out of the person's list there. false = it was not reached. */
  async unlock(blob: string): Promise<boolean> {
    if (!this.ports.ssh || !isSshTarget(this.name)) return false;
    try { return has(await this.run('unlock', [blob], policy.timeouts.probe_ms), 'unlocked'); } catch { return false; }
  }

  /** The server takes the token back, every ssh ends. false = the server was not reached: the token ends there by itself, or with the next link. */
  async end(): Promise<boolean> {
    const token = this.token;
    this.close({ phase: 'ended' });
    if (!token || !this.ports.ssh) return true;
    try { return (await this.run('revoke', [token.id], policy.timeouts.revoke_ms)).rows.some(([key]) => key === 'revoked'); } catch { return false; }
  }

  /** The program is quitting: nothing can be awaited. One ssh that outlives it gives the token back and ends by itself. */
  endNow(): void {
    const token = this.token;
    this.close({ phase: 'ended' });
    if (!token || !this.ports.ssh) return;
    let dir: string | undefined, input: number | undefined;
    try {
      dir = mkdtempSync(join(tmpdir(), 'elanous-place-'));
      const file = join(dir, 'revoke.sh');
      writeFileSync(file, SCRIPT, { mode: 0o600 }); // the script is the same for everybody: no token is in it, the word below is the token's short number
      input = openSync(file, 'r');
      (this.ports.spawn ?? nodeSpawn)(this.ports.ssh, [...this.options(), '-o', 'ClearAllForwardings=yes', '--', this.name, 'sh', '-s', '--', 'revoke', token.id],
        { stdio: [input, 'ignore', 'ignore'], detached: true, windowsHide: true }).on('error', () => undefined).unref();
    } catch { /* the token ends at the server by itself */ }
    finally {
      if (input !== undefined) closeSync(input);
      if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* the other program still reads it; the system clears the folder */ }
    }
  }

  // ── steps ──────────────────────────────────────────────────────────────────

  private async prepare(turn: number, update: boolean): Promise<void> {
    const skipped: PlaceStep[] = [];
    const step = (name: PlaceStep, percent?: number, sending = false): void => this.set(turn, { phase: 'working', step: name, skipped: [...skipped], ...(percent === undefined ? {} : { percent }), ...(sending ? { sending } : {}) });
    step('check');
    const asked = this.now();
    let seen = await this.run('probe', [], policy.timeouts.probe_ms);
    const os = one(seen, 'os');
    if (!os) throw new Problem('not-posix', undefined, tail(seen));
    if (os !== 'Linux' && os !== 'Darwin') throw new Problem('not-posix', undefined, os);
    const clock = Number(one(seen, 'clock')) * 1000;
    // The question took a while: only what cannot be the way there and back counts.
    const off = Number.isFinite(clock) ? Math.max(0, clock < asked ? asked - clock : clock - this.now()) : 0;
    let version = one(seen, 'version') ?? '';
    const missing = has(seen, 'missing');
    if (missing || update) {
      step('install', 0);
      version = await this.install((percent, sending) => { if (turn === this.turn) step('install', percent, sending); }) ?? version;
    } else skipped.push('install');
    if (olderVersion(version, policy.min_server_version)) throw new Problem('old', version || '?');
    let port = Number(one(seen, 'port'));
    if (!port || update) {
      step('start');
      seen = await this.run(update ? 'restart' : 'start', [], policy.timeouts.start_ms);
      port = Number(one(seen, 'port'));
      if (has(seen, 'fail') || !port) throw new Problem(seen.rows.find(([key]) => key === 'fail')?.[1] === 'tool' ? 'tool' : 'start', seen.rows.find(([key]) => key === 'fail')?.[2], tail(seen));
    } else skipped.push('start');
    if (port < 1 || port > 65_535) throw new Problem('start', undefined, tail(seen));
    this.serverPort = port;
    const linger = seen.rows.find(([key]) => key === 'linger');
    this.facts = { os, version, ...(linger?.[1] === 'no' && linger[2] ? { lingerOff: linger[2] } : {}), ...(has(seen, 'kept') ? { keptNo: true as const } : {}),
      ...(off > policy.clock_off_ms ? { clockOffMinutes: Math.round(off / 60_000) } : {}), ...this.gap(version) };
    this.set(turn, { phase: 'working', step: 'connect', skipped: [...skipped] });
  }

  private gap(version: string): Pick<PlaceFacts, 'behind'> { const behind = versionGap(version, this.ports.appVersion); return behind ? { behind } : {}; }

  /** The app's own version is put in place there, or nothing at all: the app sends the package it carries. What runs stays as it is until the next start. */
  private async install(progress: (percent: number, sending: boolean) => void): Promise<string> {
    this.stopped = false;
    const own = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(this.ports.appVersion ?? '')?.[1], file = this.ports.serverPackage?.();
    if (!own || !file) throw new Problem('release');
    // This computer's name there, and this one sending's: a late clearing never takes the next one away.
    const id = `${createHash('sha256').update(this.label).digest('hex').slice(0, 16)}-${randomBytes(4).toString('hex')}`;
    const room = await this.run('room', [id, own, String(policy.package.room_mb)], policy.timeouts.probe_ms);
    if (has(room, 'have')) return own;
    this.refused(room);
    this.half = id;
    const sum = await this.send(file, id, (percent) => progress(percent, true));
    this.half = null; // from here the server clears it itself
    let at = 0;
    progress(0, false);
    this.refused(await this.run('install', [id, sum, own], policy.timeouts.install_ms, (line) => {
      const mark = INSTALL_MARKS.filter(({ match }) => match.test(line)).at(-1);
      if (mark && mark.percent > at) progress(at = mark.percent, false);
    }));
    return own;
  }

  private half: string | null = null;
  /** What a broken or stopped sending left at the server. Not reached: the next sending from here clears it. */
  private clearHalf(): void {
    const id = this.half;
    this.half = null;
    if (id) void this.run('leave', [id], policy.timeouts.revoke_ms).catch(() => undefined);
  }

  private refused(said: Said): void {
    const failed = said.rows.find(([key]) => key === 'fail'), why = failed?.[1];
    if (!failed && has(said, 'done')) return;
    throw new Problem(INSTALL_FAULTS.find((one) => one === why) ?? 'install', failed?.[2], tail(said));
  }

  /** The package goes over an ssh of its own. The sum is taken from what was read here, so the server can tell a file that did not arrive whole. */
  private async send(file: string, id: string, progress: (percent: number) => void): Promise<string> {
    const size = statSync(file).size, hash = createHash('sha256');
    const child = this.sending = this.start(['-T', '-o', 'ClearAllForwardings=yes', '--', this.name, takePackage(id)]);
    let stderr = '', gone = false, sent = 0, shown = -1;
    child.stderr.on('data', (part: Buffer) => { stderr = (stderr + part.toString('utf8')).slice(-8_000); });
    const closed = new Promise<number | null>((resolve) => { const end = (code: number | null): void => { gone = true; resolve(code); }; child.once('close', end); child.once('error', () => end(null)); });
    // A server that answers but takes nothing more must not hold the person for ever.
    let still: ReturnType<typeof setTimeout> | undefined;
    const moves = (): void => { clearTimeout(still); still = setTimeout(() => { child.kill(); }, policy.package.still_ms); };
    moves();
    progress(shown = 0); // the way to stop it is there before the first piece has left: a line that takes nothing shows it too
    try {
      for await (const part of createReadStream(file, { highWaterMark: 256 * 1024 })) {
        if (gone) break;
        hash.update(part as Buffer);
        if (!child.stdin.write(part)) await Promise.race([new Promise((resolve) => child.stdin.once('drain', resolve)), closed]);
        sent += (part as Buffer).length;
        moves();
        const percent = Math.floor(sent / size * 100);
        if (percent > shown) progress(shown = percent);
      }
      child.stdin.end();
      const code = await closed;
      if (code === 0 && sent === size) return hash.digest('hex');
      const why = code === null || code === 255 ? sshProblem(stderr) : 'disk';
      throw new Problem(why === 'unreachable' && sent ? 'sent' : why, undefined, lastLines(stderr));
    } finally { clearTimeout(still); child.kill(); this.sending = null; }
  }

  private async takeToken(turn: number, first: boolean): Promise<void> {
    const before = this.token;
    const said = await this.run('token', [this.label, first ? 'first' : 'next', policy.token.ttl], policy.timeouts.token_ms);
    const value = one(said, 'token'), id = said.rows.find(([key]) => key === 'id');
    const endsAt = Date.parse(id?.[2] ?? '');
    if (!value || !/^elt_[A-Za-z0-9_-]{20,}$/u.test(value) || !/^[0-9a-f]{4,32}$/u.test(id?.[1] ?? '') || !Number.isFinite(endsAt)) throw new Problem('token');
    if (turn !== this.turn) { void this.run('revoke', [id![1]!], policy.timeouts.revoke_ms).catch(() => undefined); throw new Superseded(); }
    // The server's clock may be off: this computer counts from now.
    this.token = { value, id: id![1]!, endsAt: this.now() + ttlMs(policy.token.ttl) };
    clearTimeout(this.renewal);
    this.renewal = setTimeout(() => { void this.renew(turn); }, Math.max(0, ttlMs(policy.token.ttl) - policy.token.renew_before_ms));
    this.renewal.unref?.();
    if (!first && before) void this.run('revoke', [before.id], policy.timeouts.revoke_ms).catch(() => undefined);
  }

  private async renew(turn: number): Promise<void> {
    if (turn !== this.turn || this.state.phase !== 'up') return; // in a break the way back asks for one
    try { await this.takeToken(turn, false); this.log('token-renewed'); }
    catch { if (turn === this.turn) { this.renewal = setTimeout(() => { void this.renew(turn); }, policy.retry.slow_pause_ms); this.renewal.unref?.(); } }
  }

  private async openTunnel(turn: number): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      // The same port again after a break: the page keeps its address, so it stays as it was.
      const port = this.localPort || await (this.ports.freePort ?? freeLocalPort)();
      const key = randomBytes(32).toString('base64url'), folder = `/tmp/elanous-door-${randomBytes(16).toString('hex')}`;
      const child = this.start(['-T', '-o', 'LogLevel=DEBUG1', '-L', `127.0.0.1:${port}:${folder}/s`, '--', this.name, 'sh', '-s', '--', 'door', folder, createHash('sha256').update(key).digest('hex'), String(this.serverPort)]);
      child.stdin.write(SCRIPT); // the pipe stays open: when this program goes, the door and the way end
      const result = await this.tunnelReady(child, port);
      if (turn !== this.turn) { child.kill(); throw new Superseded(); }
      if (result === 'ready') {
        this.localPort = port;
        this.key = key;
        this.tunnel = child;
        child.once('close', () => { if (this.tunnel === child) { this.tunnel = null; this.lost(turn); } });
        if (child.exitCode !== null || child.signalCode !== null) throw new Problem('unreachable');
        return;
      }
      child.kill();
      if (result === 'no-door') throw new Problem('tool', 'bun');
      if (result !== 'taken') throw new Problem(sshProblem(result), undefined, lastLines(result));
      this.localPort = 0;
    }
    throw new Problem('busy');
  }

  /** ssh says itself that it holds the port, and the door that it is there; until then nothing is sent to it. */
  private tunnelReady(child: ChildProcessWithoutNullStreams, port: number): Promise<string> {
    return new Promise((resolve) => {
      let said = '', heard = '', holds = false, door = false;
      // ssh may stay silent for ever on a dead network: after this the try counts as failed.
      const timer = setTimeout(() => resolve(said), policy.timeouts.tunnel_ms);
      const done = (result: string): void => { clearTimeout(timer); resolve(result); };
      child.stderr.on('data', (part: Buffer) => {
        said = (said + part.toString('utf8')).slice(-16_000);
        if (said.includes(`Local forwarding listening on 127.0.0.1 port ${port}.`)) { holds = true; if (door) done('ready'); }
        else if (said.includes(`cannot listen to port: ${port}`)) done('taken');
      });
      child.stdout.on('data', (part: Buffer) => {
        heard = (heard + part.toString('utf8')).slice(-16_000);
        if (heard.includes(`${PLACE_LINE}fail tool`)) done('no-door');
        else if (heard.includes(`${PLACE_LINE}door`)) { door = true; if (holds) done('ready'); }
      });
      child.once('error', () => done(said));
      child.once('close', () => done(said));
    });
  }

  // ── break and return ───────────────────────────────────────────────────────

  private lost(turn: number): void {
    if (turn !== this.turn || this.state.phase !== 'up') return;
    this.log('away');
    this.set(turn, { phase: 'away', origin: this.origin() });
    this.back ??= this.comeBack(turn).finally(() => { this.back = null; });
  }

  /** Ends the way, and waits until the link is back. */
  private async wayAnew(): Promise<void> {
    const old = this.tunnel;
    if (old) { const closed = new Promise<void>((resolve) => { old.once('close', () => resolve()); }); old.kill(); await closed; }
    await this.back;
  }

  private async comeBack(turn: number): Promise<void> {
    const since = this.now();
    let missing: number | null = null;
    this.pressed = false;
    for (let tries = 0; turn === this.turn; tries++) {
      const pauses = policy.retry.pauses_ms;
      await this.pause(this.now() - since > policy.retry.slow_after_ms ? policy.retry.slow_pause_ms : pauses[Math.min(tries, pauses.length - 1)]!);
      if (turn !== this.turn) return;
      try {
        await this.openTunnel(turn);
        let answer = await this.ask('/v1/sessions/store');
        if (answer === null) { // the way is there, the program is not: the server was restarted, or it stopped at the sign-out
          this.dropTunnel();
          // Someone may be installing it there this minute: what has a service comes back by itself, and starting it from here would cut in.
          if (missing === null) { missing = this.now(); this.set(turn, { phase: 'away', origin: this.origin(), stopped: true }); }
          if (!this.facts?.keptNo && !this.pressed && this.now() - missing < policy.retry.start_after_ms) continue;
          this.pressed = false;
          await this.prepareAgain(turn);
          await this.openTunnel(turn);
          answer = await this.ask('/v1/sessions/store');
        }
        if (answer === 401 || !this.token || this.token.endsAt - this.now() < policy.token.renew_before_ms) { await this.takeToken(turn, false); answer = await this.ask('/v1/sessions/store'); }
        if (turn !== this.turn) return;
        if (answer === null || answer === 401) { this.dropTunnel(); continue; }
        this.log('back', { ms: this.now() - since, tries: tries + 1 });
        this.up(turn);
        return;
      } catch (error) {
        if (turn !== this.turn || error instanceof Superseded) return;
        this.dropTunnel();
        // Only what a person has to answer stops the tries; everything else may pass by itself.
        if (error instanceof Problem && ['host-key', 'host-changed', 'sign-in', 'key-open', 'old'].includes(error.why)) { await this.stopWith(turn, error); return; }
      }
    }
  }

  /** The same look at the server as at the start, without the screen of the steps. */
  private async prepareAgain(turn: number): Promise<void> {
    const seen = await this.run('start', [], policy.timeouts.start_ms);
    const port = Number(one(seen, 'port'));
    if (turn !== this.turn) throw new Superseded();
    if (!port || port > 65_535) throw new Problem('start', undefined, tail(seen));
    this.serverPort = port;
  }

  private up(turn: number): void { this.set(turn, { phase: 'up', origin: this.origin() }); if (!this.tunnel) this.lost(turn); }
  private origin(): string { return `http://127.0.0.1:${this.localPort}`; }

  /** The status the server's program gives over the tunnel · null = none. */
  private async ask(path: string, limit = policy.timeouts.answer_ms): Promise<number | null> {
    const headers: Record<string, string> = { ...(this.token ? { authorization: `Bearer ${this.token.value}` } : {}), [DOOR_HEADER]: this.key };
    if (!this.tunnel) return null;
    return await (this.ports.fetch ?? fetch)(`${this.origin()}${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(limit) })
      .then(async (answer) => { await answer.body?.cancel(); return answer.status; }, () => null);
  }

  // ── plumbing ───────────────────────────────────────────────────────────────

  private options(): readonly string[] { const key = this.ports.keyFile?.(this.name); return key ? [...SSH_OPTIONS, ...serverKeyOptions(key)] : SSH_OPTIONS; }

  private start(args: readonly string[]): ChildProcessWithoutNullStreams {
    const child = (this.ports.spawn ?? nodeSpawn)(this.ports.ssh!, [...this.options(), ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }) as ChildProcessWithoutNullStreams;
    this.children.add(child);
    child.once('close', () => this.children.delete(child));
    child.once('error', () => this.children.delete(child));
    child.stdin.on('error', () => undefined);
    child.stdout.on('error', () => undefined);
    child.stderr.on('error', () => undefined);
    return child;
  }

  /** One fixed verb of the server script. ssh gets the name and the words as separate arguments. */
  private run(verb: 'hello' | 'probe' | 'room' | 'leave' | 'install' | 'work' | 'start' | 'restart' | 'token' | 'ai' | 'unlock' | 'revoke', words: readonly string[], limitMs: number, line?: (text: string) => void): Promise<Said> {
    return new Promise((resolve, reject) => {
      const child = this.start(['-T', '-o', 'ClearAllForwardings=yes', '--', this.name, 'sh', '-s', '--', verb, ...words]);
      let text = '', stderr = '', open = '';
      // A server that stops answering in the middle of a step must not hold the person: the step ends here.
      const timer = setTimeout(() => { child.kill(); }, limitMs);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (part: string) => {
        text = (text + part).slice(-64_000);
        const lines = (open + part).split('\n');
        open = lines.pop()!.slice(-4_000);
        if (line) for (const one of lines) line(one);
      });
      child.stderr.on('data', (part: Buffer) => { stderr = (stderr + part.toString('utf8')).slice(-8_000); });
      child.once('error', () => { clearTimeout(timer); reject(new Problem('no-ssh')); });
      child.once('close', (code) => {
        clearTimeout(timer);
        const rows = text.split('\n').filter((row) => row.startsWith(PLACE_LINE)).map((row) => row.slice(PLACE_LINE.length).trim().split(' '));
        // 255 is ssh's own word: the server was not entered, or the way broke. A finished answer counts anyhow.
        if (code !== 0 && !rows.some(([key]) => key === 'done' || key === 'fail') && (code === 255 || code === null)) { reject(new Problem(sshProblem(stderr), undefined, lastLines(stderr))); return; }
        resolve({ code: code ?? 1, stderr, text, rows });
      });
      child.stdin.end(SCRIPT);
    });
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const go = (): void => { clearTimeout(timer); this.waits.delete(go); if (this.skipPause === go) this.skipPause = null; resolve(); };
      // The pause between two tries; waking the computer cuts it short.
      const timer = setTimeout(go, ms);
      this.waits.add(go);
      this.skipPause = go;
    });
  }

  private begin(): number { this.close(null); return this.turn; }
  private dropTunnel(): void { const tunnel = this.tunnel; this.tunnel = null; this.key = ''; tunnel?.kill(); }
  private close(state: PlaceState | null): void {
    this.turn++;
    clearTimeout(this.renewal);
    this.token = null;
    this.dropTunnel();
    for (const child of [...this.children]) child.kill();
    for (const go of [...this.waits]) go();
    if (state) { this.state = state; this.changed(state); }
  }
  private async stopWith(turn: number, error: unknown): Promise<void> {
    if (turn !== this.turn || error instanceof Superseded) { this.clearHalf(); return; }
    const problem = error instanceof Problem ? error : new Problem('unreachable', undefined, error instanceof Error ? error.message : undefined);
    this.log('problem', { why: problem.why });
    const token = this.token;
    this.close({ phase: 'problem', why: problem.why, ...(problem.detail ? { detail: problem.detail } : {}), ...(problem.raw ? { raw: problem.raw } : {}) });
    this.clearHalf(); // after the close, which ends every ssh of this link
    if (token) void this.run('revoke', [token.id], policy.timeouts.revoke_ms).catch(() => undefined);
  }
  private set(turn: number, state: PlaceState): void { if (turn !== this.turn) throw new Superseded(); this.state = state; this.changed(state); }
  private now(): number { return (this.ports.now ?? Date.now)(); }
  private log(event: string, data: Readonly<Record<string, string | number | boolean>> = {}): void { this.ports.log?.(event, data); }
}

const one = (said: Said, key: string): string | undefined => said.rows.find(([name]) => name === key)?.[1];
const has = (said: Said, key: string): boolean => said.rows.some(([name]) => name === key);
/** The last lines without our own rows: a token could be in those. */
const lastLines = (text: string): string => text.split(/\r?\n/u).filter((row) => row.trim() && !row.startsWith(PLACE_LINE) && !/elt_|^debug\d/u.test(row)).slice(-6).join('\n').slice(-600);
const tail = (said: Said): string => lastLines(`${said.text}\n${said.stderr}`);
const ttlMs = (text: string): number => Number.parseInt(text, 10) * ({ s: 1_000, m: 60_000, h: 3_600_000 } as Record<string, number>)[text.at(-1)!]!;
