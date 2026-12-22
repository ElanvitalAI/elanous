// kit/body-login — BODY-LOGIN-ASIDE (CEO 12-06 14:2x «정식 방법론으로 — 지금까지 결함을 잡아서 Aside 자동화로 되게»).
// S: signing agy / claude / grok into a host took a person at that host's terminal (ssh -t agy showed nothing · the URL never reached a browser).
// C: all three CLIs sign in with a loopback OAuth — they «open» a browser on the host and wait on http://localhost:<port>/…callback.
// Q: one agent-driven flow, no human (one click at most when Google asks)?
// A: `runBodyLogin` — reach → launch (Gatekeeper / first-run diagnosis) → probe (already signed in = no-op) → start the CLI's own sign-in
//    with an `open` shim that hands the URL back → approve in the first available policy browser → replay the localhost callback on the host →
//    wait for the CLI to finish → verify with a zero-cost probe → tag body:<b>=ok. Policy = graphs/policies/body-login.yaml.
// 세 얼굴: 관측 = BodyLoginReceipt (steps · outcome · reason) / 판단 근거 = the policy file / 수복과 인계 = one CEO line per human step.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export type BodyName = 'agy' | 'claude' | 'grok';
export const BODY_NAMES: readonly BodyName[] = ['agy', 'claude', 'grok'];

export interface BodySpec {
  readonly bin: string;
  readonly vendorInstall?: string;
  readonly binCandidates?: readonly string[];
  readonly binLaunchTimeoutMs?: number;
  readonly binHeldRecheckMs?: number;
  readonly door: 'acp' | 'cli';
  readonly acpCommand?: string;
  readonly authMethod?: string;
  readonly loginCommand?: string;
  readonly statusCommand?: string;
  readonly statusOkPattern?: string;
  readonly tokenFile?: string;
  readonly envUnset: readonly string[];
  readonly probe: readonly string[];
  readonly probeOkPattern: string;
  readonly probeFailPattern?: string;
  readonly authHosts: readonly string[];
  readonly binaryGlob?: string;
}

export interface BodyLoginPolicy {
  readonly remotePath: string;
  /** AGY-HOSTS-EXPAND — DISPLAY exported for the sign-in on a host with no display (Linux VM · agy refuses «No browser» otherwise). */
  readonly headlessDisplay?: string;
  readonly timeouts: { readonly reachSec: number; readonly launchSec: number; readonly installSec?: number; readonly urlSec: number; readonly browserSec: number; readonly finishSec: number; readonly probeSec: number };
  readonly account: { readonly source: string; readonly localAgyLogDir: string };
  readonly callbackHosts: readonly string[];
  readonly localHosts: readonly string[];
  readonly bodies: Readonly<Record<BodyName, BodySpec>>;
  readonly browser: { readonly asideBindingEnv?: string; readonly signedOutMarkers: readonly string[]; readonly agentLabel: string; readonly approveButtons: readonly string[]; readonly humanMarkers: readonly string[]; readonly maxSteps: number; readonly order: readonly BrowserDriverName[]; readonly autoHosts: readonly string[]; readonly pollSec: number };
  readonly registry: { readonly by: string; readonly states: readonly string[] };
  readonly remedies: Readonly<Record<string, string>>;
}

/** BROWSER-OAUTH-ADAPTER — the browsers an approval may run in, tried in order: the Elanous desktop's own browser, Aside,
 *  and the person (a handoff card). */
export type BrowserDriverName = 'desktop' | 'aside' | 'human';
export const BROWSER_DRIVERS: readonly BrowserDriverName[] = ['desktop', 'aside', 'human'];
function browserOrder(v: unknown): BrowserDriverName[] {
  if (v === undefined) return [...BROWSER_DRIVERS];
  if (!Array.isArray(v) || v[0] !== 'desktop' || new Set(v).size !== v.length || !v.every((x) => (BROWSER_DRIVERS as readonly string[]).includes(x))) {
    throw new Error(`body-login policy: browser.order must list ${BROWSER_DRIVERS.join(' · ')}`);
  }
  return v as BrowserDriverName[];
}

/** One browser that can run the approval; «unavailable» hands it to the next one in order. */
export type BrowserDriver = (url: string, account: string | null, label: string) => Promise<ApproveVerdict>;

/** Try the drivers in policy order; the first answer that is not «unavailable» wins. `via` names the browser that answered. */
export async function approveInOrder(order: readonly BrowserDriverName[], drivers: Partial<Record<BrowserDriverName, BrowserDriver>>, url: string, account: string | null, label: string): Promise<{ verdict: ApproveVerdict; via: BrowserDriverName | 'none'; tried: string[] }> {
  const tried: string[] = [];
  for (const name of order) {
    const drive = drivers[name];
    if (!drive) { tried.push(`${name}: not wired`); continue; }
    const verdict = await drive(url, account, label).catch((): ApproveVerdict => ({ kind: 'unavailable', detail: 'browser unavailable' }));
    if (verdict.kind !== 'unavailable') return { verdict, via: name, tried };
    tried.push(name);
  }
  return { verdict: { kind: 'unavailable', detail: tried.join(' · ') || 'no browser' }, via: 'none', tried };
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** Parse graphs/policies/body-login.yaml — refuses a file without the three bodies' probes. */
export function parseBodyLoginPolicy(source: string): BodyLoginPolicy {
  const d = (parse(source) ?? {}) as Record<string, any>;
  const t = d.timeouts ?? {};
  const bodies = {} as Record<BodyName, BodySpec>;
  for (const name of BODY_NAMES) {
    const b = d.bodies?.[name];
    if (!b || !str(b.bin) || !strs(b.probe).length || !str(b.probe_ok_pattern)) throw new Error(`body-login policy: bodies.${name} needs bin · probe · probe_ok_pattern`);
    const door = b.door === 'acp' ? 'acp' : 'cli';
    if (door === 'acp' && (!str(b.acp_command) || !str(b.auth_method))) throw new Error(`body-login policy: bodies.${name} door acp needs acp_command · auth_method`);
    if (door === 'cli' && !str(b.login_command)) throw new Error(`body-login policy: bodies.${name} door cli needs login_command`);
    if (!strs(b.auth_hosts).length) throw new Error(`body-login policy: bodies.${name} needs auth_hosts`);
    bodies[name] = {
      bin: b.bin, vendorInstall: str(b.vendor_install), binCandidates: strs(b.bin_candidates), binLaunchTimeoutMs: typeof b.bin_launch_timeout_ms === 'number' && b.bin_launch_timeout_ms > 0 ? b.bin_launch_timeout_ms : undefined, binHeldRecheckMs: typeof b.bin_held_recheck_ms === 'number' && b.bin_held_recheck_ms >= 0 ? b.bin_held_recheck_ms : undefined, door, acpCommand: str(b.acp_command), authMethod: str(b.auth_method), loginCommand: str(b.login_command),
      statusCommand: str(b.status_command), statusOkPattern: str(b.status_ok_pattern), tokenFile: str(b.token_file), envUnset: strs(b.env_unset),
      probe: strs(b.probe), probeOkPattern: b.probe_ok_pattern, probeFailPattern: str(b.probe_fail_pattern), binaryGlob: str(b.binary_glob), authHosts: strs(b.auth_hosts),
    };
  }
  return {
    remotePath: str(d.remote_path) ?? '$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin',
    ...(str(d.headless_display) ? { headlessDisplay: str(d.headless_display) } : {}),
    timeouts: { reachSec: num(t.reach_sec, 10), launchSec: num(t.launch_sec, 15), installSec: typeof t.install_sec === 'number' && Number.isFinite(t.install_sec) && t.install_sec > 0 ? t.install_sec : undefined, urlSec: num(t.url_sec, 45), browserSec: num(t.browser_sec, 110), finishSec: num(t.finish_sec, 60), probeSec: num(t.probe_sec, 90) },
    account: { source: str(d.account?.source) ?? 'local-agy-log', localAgyLogDir: str(d.account?.local_agy_log_dir) ?? '~/.gemini/antigravity-cli/log' },
    callbackHosts: strs(d.callback_hosts).length ? strs(d.callback_hosts) : ['localhost', '127.0.0.1'],
    localHosts: strs(d.local_hosts),
    bodies,
    browser: { asideBindingEnv: str(d.browser?.aside_binding_env), signedOutMarkers: strs(d.browser?.signed_out_markers).slice(0, 40),
      agentLabel: str(d.browser?.agent_label) ?? 'claude-code', approveButtons: strs(d.browser?.approve_buttons), humanMarkers: strs(d.browser?.human_markers), maxSteps: Math.min(40, Math.ceil(num(d.browser?.max_steps, 10))), order: browserOrder(d.browser?.order), autoHosts: strs(d.browser?.auto_hosts), pollSec: num(d.browser?.poll_sec, 3) },
    registry: { by: str(d.registry?.by) ?? 'GUARDIAN', states: strs(d.registry?.states) },
    remedies: Object.fromEntries(Object.entries(d.remedies ?? {}).filter(([, v]) => typeof v === 'string')) as Record<string, string>,
  };
}

/** Where a body's CLI is on this host: the first declared place that exists, else its bare name (PATH). */
export function bodyCommand(spec: Pick<BodySpec, 'bin' | 'binCandidates'>, userHome = homedir()): string {
  return (spec.binCandidates ?? []).map(p => p.replace(/^~(?=\/)/u, userHome)).find(p => existsSync(p)) ?? spec.bin;
}

export function loadBodyLoginPolicy(repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')): BodyLoginPolicy {
  return parseBodyLoginPolicy(readFileSync(join(repoRoot, 'graphs', 'policies', 'body-login.yaml'), 'utf8'));
}

export function isBodyName(v: string): v is BodyName { return (BODY_NAMES as readonly string[]).includes(v); }

/** Fill a CEO remedy line. */
export function remedyLine(policy: BodyLoginPolicy, kind: string, v: { host: string; body: string; detail: string }): string {
  const tpl = policy.remedies[kind] ?? `[body login] {host} {body}: ${kind} — {detail}`;
  return tpl.replaceAll('{host}', v.host).replaceAll('{body}', v.body).replaceAll('{detail}', v.detail).replaceAll('{step}', kind);
}

/** The loopback port the sign-in URL asks the browser to come back to (redirect_uri) — null when none. */
/** A URL's port with the scheme default filled in (an absent port is the default one, never «any»). */
const portOf = (u: URL): string => u.port || (u.protocol === 'https:' ? '443' : '80');

export function redirectOf(authUrl: string): { host: string; port: string; path: string } | null {
  try {
    const r = new URL(authUrl).searchParams.get('redirect_uri');
    if (!r) return null;
    const u = new URL(r);
    return { host: u.hostname, port: portOf(u), path: u.pathname };
  } catch { return null; }
}

/** Before the browser sees it: the sign-in URL is https on the body's own auth host and redirects to a loopback. */
export function authUrlRefusal(policy: BodyLoginPolicy, body: BodyName, authUrl: string): string | null {
  let u: URL;
  try { u = new URL(authUrl); } catch { return 'the sign-in URL is not a URL'; }
  if (u.protocol !== 'https:') return `the sign-in URL is ${u.protocol} — https only`;
  if (!policy.bodies[body].authHosts.includes(u.hostname)) return `the sign-in URL host ${u.hostname} is not ${body}'s (${policy.bodies[body].authHosts.join(' · ')})`;
  const r = redirectOf(authUrl);
  if (!r) return 'the sign-in URL names no loopback redirect_uri';
  if (!policy.callbackHosts.includes(r.host)) return `the sign-in URL redirects to ${r.host}, not a loopback`;
  return null;
}

/** The callback the browser landed on must be the host's own loopback, on the port the sign-in URL named. */
export function callbackRefusal(policy: BodyLoginPolicy, authUrl: string, callbackUrl: string): string | null {
  let cb: URL;
  try { cb = new URL(callbackUrl); } catch { return 'invalid callback URL'; }
  if (cb.protocol !== 'http:' || !policy.callbackHosts.includes(cb.hostname)) return `callback host ${cb.hostname} is not a loopback (${policy.callbackHosts.join(' · ')})`;
  const want = redirectOf(authUrl);
  if (!want) return 'the sign-in URL names no loopback redirect_uri — nothing to check the callback against';
  if (!policy.callbackHosts.includes(want.host)) return `the sign-in URL redirects to ${want.host}, not a loopback`;
  if (portOf(cb) !== want.port) return `callback port ${portOf(cb)} ≠ the sign-in URL's redirect port ${want.port}`;
  if (want.path && cb.pathname !== want.path) return 'callback path mismatch';
  if (!cb.searchParams.get('code') && !cb.searchParams.get('error')) return 'callback carries no code';
  if (cb.searchParams.get('error')) return cb.searchParams.get('error') === 'access_denied' ? 'access_denied' : 'provider refused sign-in';
  return null;
}

// ── ports (live = ./live.ts · sim = tests) ──
export type LaunchVerdict = { ok: true } | { ok: false; kind: 'gatekeeper' | 'launch-timeout' | 'missing'; detail: string };
export interface ProbeVerdict { readonly ok: boolean; readonly detail: string }
export interface LoginSession {
  /** The auth URL the CLI tried to open — null when it never appeared in time. */
  url(timeoutMs: number): Promise<string | null>;
  /** Replay the browser's loopback callback on the host. */
  deliver(callbackUrl: string): Promise<{ ok: boolean; detail: string }>;
  /** The CLI's own verdict after the callback (exit / ACP authenticate response). */
  finished(timeoutMs: number): Promise<{ ok: boolean; detail: string }>;
  close(): void;
}
export type ApproveVerdict = { via?: BrowserDriverName | 'desktop-tunnel' | 'none' } & (
  | { kind: 'delivered' }
  | { kind: 'callback'; url: string }
  | { kind: 'human'; detail: string }
  | { kind: 'ambiguous'; detail: string }
  | { kind: 'unavailable'; detail: string });

export interface BodyLoginPorts {
  reach(host: string): Promise<boolean>;
  install?(host: string, command: string, timeoutMs: number): Promise<ProbeVerdict>;
  launch(host: string, body: BodyName): Promise<LaunchVerdict>;
  probe(host: string, body: BodyName): Promise<ProbeVerdict>;
  start(host: string, body: BodyName): Promise<LoginSession>;
  approve(url: string, account: string | null, label?: string, remoteHost?: string): Promise<ApproveVerdict>;
  notify(text: string): Promise<boolean>;
  tag(host: string, body: BodyName, state: 'ok' | 'needs-login' | 'blocked', reason: string): Promise<{ ok: boolean; detail: string }>;
  now(): number;
}

export type BodyLoginOutcome = 'ok' | 'already' | 'needs-human' | 'failed';
export type BodyLoginStep = 'reach' | 'launch' | 'install' | 'probe' | 'start' | 'url' | 'browser' | 'relay' | 'finish' | 'verify' | 'tag';
export interface BodyLoginReceipt {
  readonly host: string;
  readonly body: BodyName;
  readonly outcome: BodyLoginOutcome;
  readonly browser?: ApproveVerdict['via'];
  /** The step the run ended on. */
  readonly step: BodyLoginStep;
  readonly reason: string;
  readonly account: string | null;
  readonly notified: string | null;
  readonly tag: string | null;
  readonly steps: readonly { step: BodyLoginStep; ok: boolean; ms: number; detail: string }[];
}

export interface BodyLoginRequest {
  readonly host: string;
  readonly body: BodyName;
  readonly account: string | null;
  /** Sign in again even when the probe already passes. */
  readonly force?: boolean;
  /** Run the policy installer only when the body is missing. */
  readonly install?: boolean;
  readonly notify?: boolean;
  readonly tag?: boolean;
}

/** The whole door, pure over its ports. Never throws: every end is a receipt with the step and the reason. */
export async function runBodyLogin(req: BodyLoginRequest, ports: BodyLoginPorts, policy: BodyLoginPolicy): Promise<BodyLoginReceipt> {
  const steps: { step: BodyLoginStep; ok: boolean; ms: number; detail: string }[] = [];
  let browser: ApproveVerdict['via'];
  let notified: string | null = null;
  let tagged: string | null = null;
  const { host, body } = req;
  const T = policy.timeouts;
  const mark = async <R>(step: BodyLoginStep, fn: () => Promise<R>, ok: (r: R) => boolean, detail: (r: R) => string): Promise<R> => {
    const t0 = ports.now();
    try {
      const r = await fn();
      steps.push({ step, ok: ok(r), ms: ports.now() - t0, detail: detail(r) });
      return r;
    } catch (e) {
      steps.push({ step, ok: false, ms: ports.now() - t0, detail: `threw: ${(e as Error).message}` });
      throw e;
    }
  };
  const end = (outcome: BodyLoginOutcome, step: BodyLoginStep, reason: string): BodyLoginReceipt =>
    ({ host, body, browser, outcome, step, reason: tagged?.startsWith('NOT WRITTEN') ? `${reason} · registry tag not written` : reason, account: req.account, notified, tag: tagged, steps });
  const tell = async (kind: string, detail: string): Promise<void> => {
    const line = remedyLine(policy, kind, { host, body, detail });
    if (req.notify === false) { notified = `(not sent) ${line}`; return; }
    notified = (await ports.notify(line).catch(() => false)) ? line : `(send failed) ${line}`;
  };
  const tag = async (state: 'ok' | 'needs-login' | 'blocked', reason: string): Promise<void> => {
    if (req.tag === false) return;
    const r = await mark('tag', () => ports.tag(host, body, state, reason), (x) => x.ok, (x) => x.detail)
      .catch((e: Error) => ({ ok: false, detail: `threw: ${e.message}` }));
    tagged = r.ok ? `body:${body}=${state} · ${r.detail}` : `NOT WRITTEN body:${body}=${state} · ${r.detail}`;
  };

  try {
    const reached = await mark('reach', () => ports.reach(host), (r) => r, (r) => (r ? 'ssh ok' : 'unreachable'));
    if (!reached) return end('failed', 'reach', `host offline: ${host} did not answer ssh within ${T.reachSec}s`);

    const checkLaunch = () => mark('launch', () => ports.launch(host, body), (r) => r.ok, (r) => (r.ok ? 'launches' : `${r.kind}: ${r.detail}`));
    let launch = await checkLaunch();
    if (!launch.ok && launch.kind === 'missing' && req.install) {
      const command = policy.bodies[body].vendorInstall;
      const timeoutSec = T.installSec;
      const install = ports.install;
      if (!command || !timeoutSec || !install) return end('failed', 'launch', `No vendor installer configured for ${body}.`);
      const result = await mark('install', () => install(host, command, timeoutSec * 1000), (r) => r.ok, (r) => r.detail);
      if (!result.ok) return end('failed', 'install', result.detail);
      launch = await checkLaunch();
    }
    if (!launch.ok) {
      if (launch.kind === 'missing') return end('failed', 'launch', `${body} is not installed on ${host}: ${launch.detail}`);
      await tell(launch.kind, launch.detail);
      await tag('blocked', `${launch.kind}: ${launch.detail}`);
      return end('needs-human', 'launch', `${launch.kind}: ${launch.detail}`);
    }

    const before = await mark('probe', () => ports.probe(host, body), (r) => r.ok, (r) => r.detail);
    if (before.ok && !req.force) {
      await tag('ok', `already signed in (${before.detail})`);
      return end('already', 'probe', `already signed in — ${before.detail}`);
    }

    const session = await mark('start', () => ports.start(host, body), () => true, () => 'sign-in started');
    try {
      const url = await mark('url', () => session.url(T.urlSec * 1000), (r) => !!r, (r) => (r ? `url ${new URL(r).host}` : 'none'));
      if (!url) {
        // The CLI may finish without a browser (already signed in — e.g. ACP authenticate answers at once under --force).
        const quick = await session.finished(1000);
        if (quick.ok) {
          // the CLI's word alone is not a sign-in: the zero-cost probe decides (review r4 must 2)
          const after = await mark('verify', () => ports.probe(host, body), (r) => r.ok, (r) => r.detail);
          if (after.ok) { await tag('ok', `finished without a browser (${after.detail})`); return end('already', 'verify', `already signed in — ${body} finished without asking for a browser (${after.detail})`); }
          await tag('needs-login', `verify failed: ${after.detail}`);
          return end('failed', 'verify', `${body} finished without a browser but the probe still fails: ${after.detail}`);
        }
      }
      if (!url) { await tag('needs-login', 'no sign-in URL'); return end('failed', 'url', `url-timeout: ${body} never handed over a sign-in URL within ${T.urlSec}s`); }

      const badUrl = authUrlRefusal(policy, body, url);
      if (badUrl) { await tag('needs-login', badUrl); return end('failed', 'url', `refused before the browser: ${badUrl}`); }
      const approved = await mark('browser', () => ports.approve(url, req.account, `Signing in to ${body} on ${host}`, host), (r) => r.kind === 'callback' || r.kind === 'delivered', (r) => (r.kind === 'callback' || r.kind === 'delivered' ? 'callback read' : `${r.kind}: ${r.detail}`));
      browser = approved.via;
      if (approved.kind === 'unavailable') { await tag('needs-login', `browser: ${approved.kind}`); await tell('aside-unavailable', approved.detail); return end('needs-human', 'browser', `aside unavailable: ${approved.detail}`); }
      if (approved.kind === 'ambiguous') { await tag('needs-login', `browser: ${approved.kind}`); await tell('account-ambiguous', approved.detail); return end('needs-human', 'browser', `account ambiguous: ${approved.detail}`); }
      if (approved.kind === 'human') { await tag('needs-login', `browser: ${approved.kind}`); await tell('browser-human', approved.detail); return end('needs-human', 'browser', `browser needs a person: ${approved.detail}`); }

      if (approved.kind === 'callback') {
        const refusal = callbackRefusal(policy, url, approved.url);
        if (refusal) { await tag('needs-login', refusal); return end('failed', 'relay', `code rejected: ${refusal}`); }
        const relayed = await mark('relay', () => session.deliver(approved.url), (r) => r.ok, (r) => r.detail);
        if (!relayed.ok) { await tag('needs-login', relayed.detail); return end('failed', 'relay', `code rejected: the host's loopback refused the callback (${relayed.detail})`); }
      }
      const fin = await mark('finish', () => session.finished(T.finishSec * 1000), (r) => r.ok, (r) => r.detail);
      if (!fin.ok) { await tag('needs-login', fin.detail); return end('failed', 'finish', `code rejected: ${body} did not accept the sign-in (${fin.detail})`); }
    } finally {
      session.close();
    }

    const after = await mark('verify', () => ports.probe(host, body), (r) => r.ok, (r) => r.detail);
    if (!after.ok) { await tag('needs-login', `verify failed: ${after.detail}`); return end('failed', 'verify', `verify failed after sign-in: ${after.detail}`); }
    await tag('ok', `signed in (${after.detail})`);
    return end('ok', 'verify', `signed in and verified — ${after.detail}`);
  } catch (e) {
    const last = steps[steps.length - 1];
    return end('failed', last?.step ?? 'reach', `error: ${(e as Error).message}`);
  }
}

/** One line per receipt for the CLI table. */
export function receiptLine(r: BodyLoginReceipt): string {
  const ms = r.steps.reduce((a, s) => a + s.ms, 0);
  return `${r.host.padEnd(8)} ${r.body.padEnd(7)} ${r.outcome.padEnd(11)} @${r.step.padEnd(7)} ${Math.round(ms / 1000)}s  ${r.reason}`;
}
