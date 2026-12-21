// kit/body-login/live — the real ports of `runBodyLogin` (ssh · the CLI's own sign-in · Aside · outbound · host registry).
// The sign-in URL comes from an `open` shim on the host (the CLI «opens a browser» → the shim writes the URL to a file the door reads):
// structured, not screen scraping. The callback the browser lands on is replayed on the host's loopback with one curl GET.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSshArgs } from '../host-exec/index.js';
import { asideApproveScript, parseAsideResult } from './aside-script.js';
import { approveInOrder, remedyLine, type BrowserDriver, type BrowserDriverName } from './index.js';
import type { ApproveVerdict, BodyLoginPolicy, BodyLoginPorts, BodyName, LaunchVerdict, LoginSession, ProbeVerdict } from './index.js';

export interface RunResult { readonly code: number | null; readonly out: string; readonly timedOut: boolean }

const q = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;
const expandHome = (p: string): string => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

let hqCache: string | null | undefined;
function declaredHq(): string | null {
  if (hqCache === undefined) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    try { hqCache = (require('../../hq/declaration.js') as typeof import('../../hq/declaration.js')).declaredHqHost(); } catch { hqCache = null; }
  }
  return hqCache ?? null;
}

/** This machine's world host name (the HQ identity when set, else the short OS hostname) · null when unreadable. */
function selfHost(): string | null {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  try { const me = (require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName(); if (me) return me; } catch { /* OS hostname */ }
  try { return hostname().split('.')[0]!.toLowerCase() || null; } catch { return null; }
}

/** «This machine»: a literal alias from the policy, or '$hq' = the declared HQ host — but only when this process IS on that host
 *  (review r4 must 1: run from a non-HQ machine, «hq» must go over ssh, never sign this machine in and tag HQ's registry row). */
export function isLocalHost(policy: BodyLoginPolicy, host: string, hq: () => string | null = declaredHq, me: () => string | null = selfHost): boolean {
  return policy.localHosts.some((h) => (h === '$hq' ? hq() === host && me() === host : h === host));
}

function argv(policy: BodyLoginPolicy, host: string, script: string, connectSec: number): [string, string[]] {
  const full = `export PATH="${policy.remotePath}:$PATH"\n${script}`;
  return isLocalHost(policy, host) ? ['/bin/zsh', ['-c', full]] : ['ssh', ['-T', ...buildSshArgs(host, full, connectSec)]];
}

/** Run one shell script on the host (or here for a local host) — never throws. */
export function runOn(policy: BodyLoginPolicy, host: string, script: string, timeoutMs: number, input?: string): RunResult {
  const [cmd, args] = argv(policy, host, script, policy.timeouts.reachSec);
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL' });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || r.signal === 'SIGKILL';
  return { code: typeof r.status === 'number' ? r.status : null, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, timedOut };
}

/** Read a host fact without blocking the fleet's other host probes. */
export function probeOn(policy: BodyLoginPolicy, host: string, script: string, timeoutMs: number): Promise<RunResult> {
  const [cmd, args] = argv(policy, host, script, policy.timeouts.reachSec);
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        out: stdout + stderr, timedOut: error?.killed === true });
    });
  });
}

const envUnset = (spec: { envUnset: readonly string[] }): string => (spec.envUnset.length ? `unset ${spec.envUnset.join(' ')}\n` : '');

/** Quarantine flags: the first field is hex; 0x40 = the person approved the first launch. */
export function quarantineApproved(flags: string): boolean {
  const n = Number.parseInt(flags.split(';')[0] ?? '', 16);
  return Number.isFinite(n) && (n & 0x40) !== 0;
}

/** Pure: classify the launch script's output. */
export function classifyLaunch(bin: string, r: RunResult): LaunchVerdict {
  if (/^MISSING$/mu.test(r.out) || r.code === 127) return { ok: false, kind: 'missing', detail: `${bin} not on PATH` };
  if (/^LAUNCH-OK$/mu.test(r.out)) return { ok: true };
  const held = [...r.out.matchAll(/^QUARANTINE (\S.*?) (\S+)$/gmu)].filter((m) => m[2] !== 'none' && !quarantineApproved(m[2]!));
  if (held.length) return { ok: false, kind: 'gatekeeper', detail: held[0]![1]! };
  const rc = /^LAUNCH-RC (\d+)$/mu.exec(r.out)?.[1];
  if (rc) return { ok: false, kind: 'launch-timeout', detail: `${bin} --version exited ${rc}` };
  return { ok: false, kind: 'launch-timeout', detail: `${bin} --version` };
}

/** Pure: does a probe output say «signed in»? */
export function probeVerdict(spec: { probeOkPattern: string; probeFailPattern?: string }, r: RunResult): ProbeVerdict {
  const failed = 'Sign-in probe failed';
  if (r.timedOut) return { ok: false, detail: 'probe timed out' };
  if (spec.probeFailPattern && new RegExp(spec.probeFailPattern, 'i').test(r.out)) return { ok: false, detail: failed };
  if (r.code === 0 && new RegExp(spec.probeOkPattern, 'i').test(r.out)) return { ok: true, detail: 'Sign-in verified' };
  return { ok: false, detail: `exit ${r.code ?? '?'}: ${failed}` };
}

/** The account the browser picks: --account, else the newest `email=` line of this machine's own agy log. */
export function resolveAccount(policy: BodyLoginPolicy, explicit: string | null): string | null {
  if (explicit) return explicit;
  if (policy.account.source !== 'local-agy-log') return null;
  const dir = expandHome(policy.account.localAgyLogDir);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith('.log')).map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(0, 20);
  for (const f of files) {
    const hits = [...readFileSync(f, 'utf8').matchAll(/email=([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+)/gu)];
    if (hits.length) return hits[hits.length - 1]![1]!;
  }
  return null;
}

/** Pure: the loopback sign-in URL in a CLI's own output (fallback when it never called `open`). */
export function loopbackUrlIn(text: string): string | null {
  for (const m of text.matchAll(/https:\/\/[^\s"'<>]+/gu)) {
    if (/redirect_uri=http%3A%2F%2F(localhost|127\.0\.0\.1)/iu.test(m[0])) return m[0];
  }
  return null;
}

class CliSession implements LoginSession {
  private buf = '';
  private exit: number | null | undefined = undefined;
  private pid: string | null = null;
  constructor(private readonly policy: BodyLoginPolicy, private readonly host: string, private readonly body: BodyName,
    private readonly dir: string, private readonly child: ChildProcess) {
    child.stdout?.on('data', (d) => { this.buf += String(d); const m = /ELN-PID (\d+)/u.exec(this.buf); if (m) this.pid = m[1]!; });
    child.stderr?.on('data', (d) => { this.buf += String(d); });
    child.on('exit', (code) => { this.exit = code; });
    if (this.policy.bodies[body].door === 'acp') {
      // ACP v1: initialize → authenticate(methodId). The CLI opens the browser through the shim; the answer to id 2 is the verdict.
      const send = (o: object): void => { child.stdin?.write(`${JSON.stringify(o)}\n`); };
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
      send({ jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId: this.policy.bodies[body].authMethod } });
    }
  }
  private readUrlFile(): string {
    if (isLocalHost(this.policy, this.host)) { try { return readFileSync(join(this.dir, 'url'), 'utf8'); } catch { return ''; } }
    return runOn(this.policy, this.host, `cat ${q(`${this.dir}/url`)} 2>/dev/null`, 15_000).out;
  }
  /** The ACP authenticate response (JSON-RPC id 2) — parsed line by line, never a substring match. */
  private acpAnswer(): { result?: unknown; error?: { message?: string } } | null {
    for (const line of this.buf.split('\n')) {
      if (!line.startsWith('{')) continue;
      try { const m = JSON.parse(line) as { id?: unknown; result?: unknown; error?: { message?: string } }; if (m.id === 2) return m; } catch { /* partial line */ }
    }
    return null;
  }
  private acpAnswered(): boolean { return this.acpAnswer() !== null; }
  async url(timeoutMs: number): Promise<string | null> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const fromShim = this.readUrlFile().split('\n').map((l) => l.trim()).find((l) => l.startsWith('https://'));
      if (fromShim) return fromShim;
      const fromOut = loopbackUrlIn(this.buf);
      if (fromOut) return fromOut;
      if (this.exit !== undefined) return null;
      // ACP answered authenticate without opening a browser (already signed in) — no URL will come.
      if (this.policy.bodies[this.body].door === 'acp' && this.acpAnswered()) return null;
      await Bun.sleep(1000);
    }
    return null;
  }
  async deliver(callbackUrl: string): Promise<{ ok: boolean; detail: string }> {
    // On this machine the browser reaches the CLI's loopback itself — a replay would spend the code twice.
    if (isLocalHost(this.policy, this.host)) {
      // The code is single-use: never replay it here — the CLI's own verdict (finish step) decides.
      return { ok: true, detail: 'the browser reached the local loopback directly (no replay)' };
    }
    const r = runOn(this.policy, this.host, "curl -g -s -m 20 -o /dev/null -w '%{http_code}' --config -",
      30_000, 'url = ' + JSON.stringify(new URL(callbackUrl).href) + '\n');
    const code = /(\d{3})\s*$/u.exec(r.out.trim())?.[1] ?? '';
    return { ok: /^[23]\d\d$/u.test(code), detail: code ? `loopback answered ${code}` : 'loopback unavailable' };
  }
  async finished(timeoutMs: number): Promise<{ ok: boolean; detail: string }> {
    const until = Date.now() + timeoutMs;
    const acp = this.policy.bodies[this.body].door === 'acp';
    while (Date.now() < until) {
      if (acp) {
        const m = this.acpAnswer();
        if (m?.error) return { ok: false, detail: 'CLI authentication failed' };
        if (m && 'result' in m) return { ok: true, detail: 'ACP authenticate answered' };
        if (this.exit !== undefined) return { ok: false, detail: `agy acp exited ${this.exit}` };
      } else if (this.exit !== undefined) {
        return { ok: this.exit === 0, detail: `CLI exited ${this.exit}` };
      }
      await Bun.sleep(1000);
    }
    return { ok: false, detail: `no answer within ${Math.round(timeoutMs / 1000)}s` };
  }
  close(): void {
    const cleanup = `${this.pid ? `kill ${this.pid} 2>/dev/null; ` : ''}rm -rf ${q(this.dir)}`;
    runOn(this.policy, this.host, cleanup, 15_000);
    try { this.child.kill('SIGTERM'); } catch { /* gone */ }
  }
}

/** The shell that starts the body's own sign-in with the `open` shim first on PATH. */
export function startScript(policy: BodyLoginPolicy, body: BodyName, dir: string): string {
  const spec = policy.bodies[body];
  const cmd = spec.door === 'acp' ? spec.acpCommand! : spec.loginCommand!;
  return [
    `D=${q(dir)}`,
    'mkdir -p "$D" && chmod 700 "$D"',
    `cat > "$D/open" <<'ELN_SHIM'`,
    '#!/bin/sh',
    'for a in "$@"; do case "$a" in http*) printf \'%s\\n\' "$a" >> "$(dirname "$0")/url";; esac; done',
    'exit 0',
    'ELN_SHIM',
    'chmod +x "$D/open"',
    // Linux CLIs open the browser through xdg-open — the same shim answers under that name.
    'ln -sf "$D/open" "$D/xdg-open"',
    'export PATH="$D:$PATH" BROWSER="$D/open"',
    ...(policy.headlessDisplay ? [`[ -n "$DISPLAY$WAYLAND_DISPLAY" ] || [ "$(uname -s)" = Darwin ] || export DISPLAY=${q(policy.headlessDisplay)}`] : []),
    envUnset(spec).trimEnd(),
    'echo "ELN-PID $$"',
    `exec ${cmd}`,
  ].filter(Boolean).join('\n');
}

export interface LivePortDeps {
  readonly notify?: (line: string) => Promise<boolean>;
  readonly asideBin?: string;
  readonly runAside?: (args: string[]) => Promise<string>;
  /** BROWSER-OAUTH-ADAPTER — the desktop browser driver (tests inject one; default = the desktop app's bridge). */
  readonly desktop?: BrowserDriver;
}

export function livePorts(policy: BodyLoginPolicy, deps: LivePortDeps = {}): BodyLoginPorts {
  const T = policy.timeouts;
  const approveInAside = async (url: string, account: string | null): Promise<ApproveVerdict> => {
    const unavailable = { kind: 'unavailable', detail: 'No matching browser session' } as const;
    const key = policy.browser.asideBindingEnv;
    if (!key || !account) return unavailable;
    const { host, profile, account: owner, provider } = JSON.parse(process.env[key] || '{}');
    const safe = (s: unknown) => typeof s === 'string' && /^[a-z0-9][a-z0-9.-]{0,252}$/i.test(s);
    if (!safe(host) || !safe(profile) || profile.toLowerCase() === 'default' ||
        owner !== account || provider !== new URL(url).hostname) return unavailable;
    const work = mkdtempSync(join(tmpdir(), 'eln-body-login-aside-'));
    try {
      const file = join(work, 'approve.js');
      const pad = randomBytes(8192);
      writeFileSync(file, asideApproveScript({ url, account, policy, pad }), { mode: 0o600 });
      const args = ['repl', '--host', host, '--profile', profile, '--agent', policy.browser.agentLabel,
        '--title', 'body login: approve sign-in', '--file', file];
      if (deps.runAside) return parseAsideResult(await deps.runAside(args), 0, pad);
      const r = spawnSync(deps.asideBin ?? 'aside', args, { encoding: 'utf8', timeout: T.browserSec * 1000 + 15_000 });
      return parseAsideResult(r.stdout ?? '', r.status, pad);
    } finally { rmSync(work, { recursive: true, force: true }); }
  };
  const notify = async (line: string): Promise<boolean> => {
    if (deps.notify) return deps.notify(line);
    const { sendOutbound } = await import('../../domains/outbound-alert.js');
    return sendOutbound(line, 'body-login');
  };
  return {
    now: () => Date.now(),
    async reach(host) {
      if (isLocalHost(policy, host)) return true;
      return runOn(policy, host, 'true', (T.reachSec + 5) * 1000).code === 0;
    },
    async install(host, command, timeoutMs) {
      const result = runOn(policy, host, `bash -o pipefail -c ${q(command)}`, timeoutMs);
      if (result.timedOut) return { ok: false, detail: 'Vendor installer timed out.' };
      return result.code === 0
        ? { ok: true, detail: 'Vendor installer completed.' }
        : { ok: false, detail: `Vendor installer failed (exit ${result.code ?? 'unknown'}).` };
    },
    async launch(host, body): Promise<LaunchVerdict> {
      const spec = policy.bodies[body];
      const ticks = T.launchSec * 2;
      const script = [
        `B=$(command -v ${spec.bin}) || { echo MISSING; exit 127; }`,
        'F=$(mktemp)',
        '"$B" --version >"$F" 2>&1 &',
        'P=$!; i=0',
        'while kill -0 $P 2>/dev/null; do',
        `  i=$((i+1)); if [ $i -gt ${ticks} ]; then kill -9 $P 2>/dev/null; echo LAUNCH-TIMEOUT`,
        spec.binaryGlob ? `    for x in ${spec.binaryGlob}; do [ -e "$x" ] && printf 'QUARANTINE %s %s\\n' "$x" "$(xattr -p com.apple.quarantine "$x" 2>/dev/null || echo none)"; done` : '    :',
        '    rm -f "$F"; exit 124; fi',
        '  sleep 0.5',
        'done',
        // the exit status of --version decides (review r4 must 4): a crash that ends quickly is not a launch
        'wait $P; RC=$?',
        'cat "$F"; rm -f "$F"; if [ $RC -eq 0 ]; then echo LAUNCH-OK; else echo "LAUNCH-RC $RC"; fi',
      ].join('\n');
      return classifyLaunch(spec.bin, await probeOn(policy, host, script, (T.launchSec + 20) * 1000));
    },
    async probe(host, body): Promise<ProbeVerdict> {
      const spec = policy.bodies[body];
      if (spec.tokenFile) {
        const has = (await probeOn(policy, host, `test -s ${spec.tokenFile.replace(/^~\//u, '"$HOME"/')} && echo HAS || echo NONE`, 20_000)).out;
        if (!/HAS/u.test(has)) return { ok: false, detail: 'no sign-in token on the host' };
      }
      if (spec.statusCommand && spec.statusOkPattern) {
        const st = await probeOn(policy, host, `${envUnset(spec)}${spec.statusCommand}`, 30_000);
        if (!new RegExp(spec.statusOkPattern, 'u').test(st.out)) return { ok: false, detail: 'Sign-in status unavailable' };
      }
      let last: ProbeVerdict = { ok: false, detail: 'no probe' };
      for (const cmd of spec.probe) {
        const r = await probeOn(policy, host, `cd /tmp\n${envUnset(spec)}${cmd} </dev/null`, T.probeSec * 1000);
        last = probeVerdict(spec, r);
        if (last.ok) return last;
        if (!/unexpected argument|unknown (sub)?command/iu.test(r.out)) return last;
      }
      return last;
    },
    async start(host, body): Promise<LoginSession> {
      const dir = `/tmp/eln-body-login-${randomBytes(6).toString('hex')}`;
      const [cmd, args] = argv(policy, host, startScript(policy, body, dir), T.reachSec);
      const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      return new CliSession(policy, host, body, dir, child);
    },
    async approve(url, account, label = 'Signing in', remoteHost): Promise<ApproveVerdict> {
      // One chain for local and remote sign-ins: the Elanous desktop first (a non-local host tunnels the callback
      // to that host's CLI), then the bound Aside profile, then a handoff card. The receipt names the stage that ended it.
      const remote = remoteHost && !isLocalHost(policy, remoteHost) ? remoteHost : undefined;
      const tunnel = !!remote && !deps.desktop;
      const drivers: Partial<Record<BrowserDriverName, BrowserDriver>> = {
        desktop: deps.desktop ?? desktopDriver(policy, notify, undefined, undefined, undefined, remote),
        aside: (u, a) => approveInAside(u, a),
        // runBodyLogin sends a single card, respecting --no-notify. Never send the authorization URL.
        human: async () => ({ kind: 'human', detail: 'No matching signed-in browser profile' }),
      };
      const { verdict, via, tried } = await approveInOrder(policy.browser.order, drivers, url, account, label);
      const stage = via === 'desktop' && tunnel ? 'desktop-tunnel' : via;
      console.error(`[body-login] browser via=${stage}${tried.length ? ` tried=${tried.join(' · ')}` : ''} verdict=${verdict.kind}`);
      return { ...verdict, via: stage };
    },
    notify,
    async tag(host, body, state, reason) {
      const { writeHost } = await import('../../resource-ledger/host-registry.js');
      const remove = policy.registry.states.filter((s) => s !== state).map((s) => `body:${body}=${s}`);
      const plan = writeHost({ op: 'tag', host, by: policy.registry.by, reason: `eln body login: ${reason}`, addTags: [`body:${body}=${state}`], removeTags: remove });
      return { ok: plan.result === 'applied' || plan.result === 'noop', detail: `${plan.result}: ${plan.why}` };
    },
  };
}

/** BROWSER-OAUTH-ADAPTER — run the approval in the Elanous desktop's own browser (hidden tab · the person's sign-ins) through
 *  its bridge (desktop_browser_oauth). No desktop app running = «unavailable» (the next browser in order takes it). */
export function desktopDriver(
  policy: BodyLoginPolicy,
  notify: (line: string) => Promise<boolean>,
  call: (name: 'desktop_browser_oauth', args: Record<string, unknown>) => Promise<Record<string, unknown>> = async (name, args) => (await import('../../tool-runtime/desktop-browser-runtimes.js')).callDesktopBrowser(name, args),
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
  remoteHost?: string,
): BrowserDriver {
  return async (url, account, label) => {
    const authHosts = [...new Set(Object.values(policy.bodies).flatMap((b) => b.authHosts))];
    const r = await call('desktop_browser_oauth', {
      url, remoteHost, account: account ?? undefined, label, callbackHosts: [...policy.callbackHosts], autoHosts: [...authHosts, ...policy.browser.autoHosts],
      signedOutMarkers: policy.browser.signedOutMarkers, approveButtons: [...policy.browser.approveButtons], humanMarkers: [...policy.browser.humanMarkers], maxSteps: policy.browser.maxSteps,
    });
    if (remoteHost) {
      if (r.ok === true && r.kind === 'delivered') return { kind: 'delivered' };
      // A page that needs the person stays with the person; a captcha never switches profiles.
      if (r.ok === true && (r.kind === 'human' || r.kind === 'ambiguous')) return { kind: 'human', detail: 'Remote sign-in did not complete. Continue in the Elanous browser, then retry.' };
      // Tunnel failed / timed out / no desktop session: the next browser in order (the bound Aside profile) takes it.
      return { kind: 'unavailable', detail: `desktop tunnel: ${String(r.kind ?? r.code ?? 'error')}` };
    }
    if (r.code === 'desktop-not-running' || (r.ok === true && r.kind === 'unavailable' && r.detail === 'no-session')) {
      return { kind: 'unavailable', detail: 'No desktop session' };
    }
    if (r.ok !== true) return { kind: 'human', detail: 'Check the Elanous browser' };
    if (r.kind === 'callback' && typeof r.url === 'string') return { kind: 'callback', url: r.url };
    // The page needs the person: tell them where it waits, keep the CLI's sign-in open, and read the callback once they finish.
    if (typeof r.pending === 'string') {
      await notify(remedyLine(policy, 'desktop-continue', { host: label, body: '', detail: 'Verification required' }));
      const until = now() + policy.timeouts.browserSec * 1000;
      while (now() < until) {
        await sleep(policy.browser.pollSec * 1000);
        const p = await call('desktop_browser_oauth', { pending: r.pending });
        if (p.ok === true && p.kind === 'callback' && typeof p.url === 'string') return { kind: 'callback', url: p.url };
        if (p.ok !== true) break;
      }
    }
    if (r.kind === 'ambiguous') return { kind: 'ambiguous', detail: 'Verification required' };
    return { kind: 'human', detail: 'Verification required' };
  };
}
