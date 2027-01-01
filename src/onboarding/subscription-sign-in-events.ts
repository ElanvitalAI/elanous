// DESKTOP-ZERO-SETUP-DAEMON (0.4.5 P0 UX) — `elanous onboarding sign-in [service] --events`: the same subscription sign-in
// (runSubscriptionSignIn · #42234) driven by the desktop app instead of a terminal. No logic of its own: it only maps the
// sign-in's questions to JSON lines and back.
//
//   stdout (one JSON object per line):
//     {t:"brain", usable}                 — is a brain already set? (usable + no service asked → done at once)
//     {t:"line", text}                    — a progress line the terminal would have printed
//     {t:"confirm"|"choose"|"ask"|"secret", id, …}   — a question; the app answers on stdin {id, answer}
//     {t:"open-url", url}                 — a vendor sign-in page: the app opens it in its own browser pane (human tab)
//     {t:"page-opened", url}              — Windows: our own sign-in gave this page to the browser itself; the app only says so
//     {t:"page-by-program"}               — Windows: a maker's program is running and opens its page itself; it may not say so
//     {t:"done", ok, vendor?, model?, reason?}
//   stdin: {id, answer} per line. A pasted key («secret») is read here and never echoed back or logged.
//
// No system browser: the vendor CLI (and elanous's own ChatGPT OAuth) open pages through `open` / `xdg-open` / $BROWSER.
// Those are shimmed to a script that writes the URL to a sink file this process watches, so the page lands in the app.
import { makersSignInPage } from './ai-connect.js';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { agyBrowserSignIn } from './agy-browser-sign-in.js';
import { sanitizeLine } from './sign-in-sanitize.js';
import type { SignInDeps, SignInResult, SubscriptionVendor, VendorState } from './subscription-sign-in.js';

export { sanitizeLine } from './sign-in-sanitize.js';

export type SignInEvent =
  | { t: 'brain'; usable: boolean }
  | { t: 'line'; text: string }
  | { t: 'confirm'; id: string; question: string; defaultYes: boolean }
  | { t: 'choose'; id: string; options: Array<{ vendor: SubscriptionVendor; label: string; state: string; ready: boolean }>; preselected: SubscriptionVendor | null; nothingFound: boolean }
  | { t: 'ask'; id: string; prompt: string }
  | { t: 'secret'; id: string; prompt: string }
  | { t: 'open-url'; url: string }
  | { t: 'page-opened'; url: string }
  | { t: 'page-by-program' }
  | { t: 'done'; ok: boolean; vendor?: SubscriptionVendor; model?: string; reason?: string };

export interface EventIo {
  emit: (event: SignInEvent) => void;
  /** Resolves the answer for a question id (null = the app closed the question / stdin ended). */
  answer: (id: string) => Promise<unknown>;
}

/** Vendors the app can finish without a user-facing terminal. */
export const DESKTOP_SIGN_IN_VENDORS: readonly SubscriptionVendor[] = ['codex', 'claude', 'agy', 'grok', 'glm', 'openrouter'];

/** The shim directory: `open` (macOS), `xdg-open` (Linux), `browser` ($BROWSER) — URLs go to the sink, anything else to the real tool. */
export function writeOpenShims(dir: string, sink: string, platform: NodeJS.Platform = process.platform): { pathPrefix: string; browser: string } {
  mkdirSync(dir, { recursive: true });
  const script = (fallback: string) => [
    '#!/bin/sh',
    'for a in "$@"; do',
    '  case "$a" in',
    `    http://*|https://*) printf '%s\\n' "$a" >> '${sink.replaceAll("'", "'\\''")}'; exit 0 ;;`,
    '  esac',
    'done',
    fallback,
    '',
  ].join('\n');
  const files: Record<string, string> = {
    open: script(platform === 'darwin' ? 'exec /usr/bin/open "$@"' : 'exit 1'),
    'xdg-open': script('exit 1'),
    browser: script('exit 1'),
  };
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body, { mode: 0o700 });
    chmodSync(join(dir, name), 0o700);
  }
  return { pathPrefix: dir, browser: join(dir, 'browser') };
}

/** Watch the sink: every new URL line → one open-url event. Returns a stop function. */
export function watchUrlSink(sink: string, onUrl: (url: string) => void, intervalMs = 250): (() => void) & { flush: () => void } {
  let seen = 0;
  const tick = () => {
    let text = '';
    try { text = readFileSync(sink, 'utf8'); } catch { return; }
    const lines = text.split('\n').filter(Boolean);
    for (; seen < lines.length; seen += 1) {
      const url = lines[seen]!.trim();
      if (/^https?:\/\//.test(url)) onUrl(url);
    }
  };
  const timer = setInterval(tick, intervalMs);
  return Object.assign(() => { tick(); clearInterval(timer); }, { flush: tick });
}

/** Run a vendor command with pipes (no terminal): its lines become sanitized `line` events. */
export function pipedAttached(emit: (e: SignInEvent) => void, printed: (line: string) => void = () => {}) {
  return (command: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<number | null> => new Promise((resolve) => {
    let child;
    try { child = spawn(command, [...args], { env, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { resolve(null); return; }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      createInterface({ input: stream }).on('line', (line) => {
        // eslint-disable-next-line no-control-regex
        const plain = line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
        printed(plain); // before the address loses its query to the sanitizer
        const text = sanitizeLine(plain).trim();
        if (text) emit({ t: 'line', text });
      });
    }
    child.once('error', () => { clearTimeout(timer); resolve(null); });
    child.once('close', (status) => { clearTimeout(timer); resolve(status); });
  });
}

/** The sign-in's interactive hooks, as JSON questions. `describe`/`ready` come from the sign-in module (no copies). */
export function eventDeps(
  io: EventIo,
  kit: { describe: (s: VendorState) => string; ready: (s: VendorState) => boolean; label: Readonly<Record<SubscriptionVendor, string>> },
  /** Called once the person picked a way in: from then on a page a vendor opens is theirs to sign in on. */
  onArmed: () => void = () => {},
  /** Every line a vendor's program printed, unsanitized (never emitted from here). */
  printed: (line: string) => void = () => {},
): Pick<SignInDeps, 'print' | 'confirm' | 'choose' | 'ask' | 'askSecret' | 'attached'> {
  let seq = 0;
  const nextId = () => `q${++seq}`;
  return {
    print: (line) => io.emit({ t: 'line', text: sanitizeLine(line) }),
    confirm: async (question, defaultYes = true) => {
      const id = nextId();
      io.emit({ t: 'confirm', id, question, defaultYes });
      const a = await io.answer(id);
      return a === null || a === undefined ? false : a === true;
    },
    choose: async (states, preselected, nothingFound) => {
      const id = nextId();
      const options = states
        .filter((s) => DESKTOP_SIGN_IN_VENDORS.includes(s.vendor) || kit.ready(s))
        .filter((s) => !(s.unsupported && !s.installed))
        .map((s) => ({ vendor: s.vendor, label: kit.label[s.vendor], state: kit.describe(s), ready: kit.ready(s) }));
      io.emit({ t: 'choose', id, options, preselected: nothingFound ? null : preselected, nothingFound });
      const a = await io.answer(id);
      onArmed();
      if (a === 'none') return 'none';
      return typeof a === 'string' && options.some((o) => o.vendor === a) ? a as SubscriptionVendor : null;
    },
    ask: async (prompt) => {
      const id = nextId();
      io.emit({ t: 'ask', id, prompt });
      const a = await io.answer(id);
      return typeof a === 'string' ? a : 'q';
    },
    askSecret: async (prompt) => {
      const id = nextId();
      io.emit({ t: 'secret', id, prompt });
      const a = await io.answer(id);
      return typeof a === 'string' ? a : undefined;
    },
    attached: (command, args, env, timeoutMs) => { onArmed(); return pipedAttached(io.emit, printed)(command, args, env, timeoutMs); },
  };
}

/** stdin JSON lines → answers by id. */
export function stdinAnswers(input: NodeJS.ReadableStream = process.stdin): EventIo['answer'] {
  const pending = new Map<string, (v: unknown) => void>();
  const early = new Map<string, unknown>();
  let ended = false;
  const rl = createInterface({ input });
  rl.on('line', (line) => {
    let msg: { id?: unknown; answer?: unknown };
    try { msg = JSON.parse(line) as typeof msg; } catch { return; }
    if (typeof msg.id !== 'string') return;
    const resolve = pending.get(msg.id);
    if (resolve) { pending.delete(msg.id); resolve(msg.answer); } else early.set(msg.id, msg.answer);
  });
  rl.on('close', () => { ended = true; for (const resolve of pending.values()) resolve(null); pending.clear(); });
  return (id) => {
    if (early.has(id)) { const v = early.get(id); early.delete(id); return Promise.resolve(v); }
    if (ended) return Promise.resolve(null);
    return new Promise((resolve) => pending.set(id, resolve));
  };
}

export interface RunSignInEventsDeps {
  emit?: (event: SignInEvent) => void;
  answer?: EventIo['answer'];
  /** Is a brain already set (the saved config resolves to a usable LLM)? */
  usable?: () => Promise<boolean>;
  /** The terminal command, with the hooks above. */
  run?: (service: string | undefined, deps: SignInDeps & { isTTY?: boolean }) => Promise<SignInResult | null>;
  env?: NodeJS.ProcessEnv;
  /** Add another subscription or sign in again: ask even when a brain is already set. */
  again?: boolean;
  platform?: NodeJS.Platform;
}

export async function runSignInEvents(service: string | undefined, deps: RunSignInEventsDeps = {}): Promise<SignInResult | null> {
  const emit = deps.emit ?? ((e: SignInEvent) => { process.stdout.write(`${JSON.stringify(e)}\n`); });
  const answer = deps.answer ?? stdinAnswers();
  const usable = deps.usable ?? (async () => {
    try {
      const { getUserConfig } = await import('../user-config.js');
      return (await import('../llm/usable-llm.js')).resolveUsableLlm({ config: getUserConfig() }).usable === true;
    } catch { return false; }
  });
  const already = await usable();
  emit({ t: 'brain', usable: already });
  if (already && !service && !deps.again) { emit({ t: 'done', ok: true, reason: 'already-set' }); return null; }

  const env = deps.env ?? process.env;
  const dir = mkdtempSync(join(tmpdir(), 'eln-sign-in-'));
  const sink = join(dir, 'urls');
  writeFileSync(sink, '', { mode: 0o600 });
  const shims = writeOpenShims(join(dir, 'bin'), sink);
  // This process too: elanous's own ChatGPT OAuth opens its page from here.
  const saved = { PATH: env.PATH, BROWSER: env.BROWSER, inApp: env.ELANOUS_BROWSER_IN_APP };
  // Pages open in the app's pane — also from WSL (the pane reaches WSL's loopback callback through localhost forwarding),
  // so the sign-in neither opens the Windows browser nor falls back to a device code.
  env.ELANOUS_BROWSER_IN_APP = '1';
  env.PATH = `${shims.pathPrefix}${delimiter}${env.PATH ?? ''}`;
  env.BROWSER = shims.browser;
  // Windows cannot run our stand-in opener (a shell script): ChatGPT's and Google's pages are opened by the sign-in itself, so
  // they are only reported. 12-30, a clean Windows 11: ChatGPT's page was open in Edge while the row said it did not open.
  const windows = (deps.platform ?? process.platform) === 'win32';
  // Detection runs vendor status commands, and one of them (`agy -p /usage` signed out) opens Google's sign-in page by
  // itself (measured 12-03 on a clean macOS HOME). A page is shown only after the person picked a way in.
  let armed = false;
  let agyActive = false;
  let agyUrlShown: string | undefined;
  const openAgyUrl = (url: string) => {
    // A PTY settle callback can see a URL prefix before the rest of the write arrives.
    if (agyUrlShown && (url.length <= agyUrlShown.length || !url.startsWith(agyUrlShown))) return;
    agyUrlShown = url;
    emit({ t: windows ? 'page-opened' : 'open-url', url });
  };
  const stop = watchUrlSink(sink, (url) => {
    if (agyActive) openAgyUrl(url);
    else if (armed) emit({ t: 'open-url', url });
    else emit({ t: 'line', text: `A sign-in page opened while checking subscriptions was not shown (${sanitizeLine(url)}).` });
  });
  try {
    const kit = await import('./subscription-sign-in.js');
    armed = !!service && kit.parseVendorName(service) !== 'agy';
    // Windows: a vendor's program cannot open its page through our shim (a shell script), so the page never reached the app and
    // the person waited for a browser that did not come. The address it prints instead is handed over as the page, once.
    let printedPage: string | undefined;
    const printed = !windows ? undefined : (line: string) => {
      if (printedPage || !armed) return;
      const url = makersSignInPage(line);
      if (url) { printedPage = url; emit({ t: 'open-url', url }); }
    };
    const hooks = eventDeps({ emit, answer }, { describe: kit.describeVendorState, ready: kit.ready, label: kit.SIGN_IN_CHOICE_LABEL }, () => { stop.flush(); armed = true; }, printed);
    const run = deps.run ?? (async (s, d) => (await import('./subscription-sign-in-cli.js')).runSignInCommand(s, d));
    // ChatGPT: Elanous's own sign-in (it opens its page through the shim and writes ~/.codex/auth.json, so the `codex` command
    // shares the login). The `codex login` CLI opens the browser itself on macOS (LaunchServices, not `open`/$BROWSER —
    // measured 12-04 on mbp), so in the app it is not used.
    const binary = (v: Parameters<typeof kit.vendorBinary>[0]) => (v === 'codex' ? null : kit.vendorBinary(v, env));
    const result = await run(service, {
      ...hooks, isTTY: true, env, wsl: false, binary,
      ...(windows ? {
        pageOpened: (url: string) => emit({ t: 'page-opened', url }),
        attached: (...call: Parameters<NonNullable<typeof hooks.attached>>) => { if (call[0] !== 'bash') emit({ t: 'page-by-program' }); return hooks.attached!(...call); },
      } : {}),
      agyBrowserSignIn: async (command, childEnv, timeoutMs, ptyOutputSettleMs) => {
        armed = false;
        stop.flush();
        agyActive = true;
        agyUrlShown = undefined;
        try {
          return await agyBrowserSignIn(command, childEnv, timeoutMs, ptyOutputSettleMs, openAgyUrl);
        } finally {
          stop.flush();
          agyActive = false;
        }
      },
    });
    stop.flush();
    emit(result?.ok
      ? { t: 'done', ok: true, ...(result.brain ? { vendor: result.brain.vendor, model: result.brain.model } : {}) }
      : { t: 'done', ok: false, reason: result?.reason ?? 'stopped' });
    return result;
  } catch (error) {
    emit({ t: 'done', ok: false, reason: sanitizeLine((error as Error)?.message ?? String(error)) });
    return null;
  } finally {
    stop();
    env.PATH = saved.PATH;
    if (saved.BROWSER === undefined) delete env.BROWSER; else env.BROWSER = saved.BROWSER;
    if (saved.inApp === undefined) delete env.ELANOUS_BROWSER_IN_APP; else env.ELANOUS_BROWSER_IN_APP = saved.inApp;
    rmSync(dir, { recursive: true, force: true });
  }
}
