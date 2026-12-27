// BROWSER-WORKER-ASIDE-EGO · BROWSER-WORKER-CLOUD-ADAPTER — how a kind=browser worker talks to each kind of browser.
// One driver per *kind* of browser (desktop-bridge · ego-browser · aside-repl · cloud-http), never per provider instance:
// which providers exist, their order and their numbers live in graphs/policies/browser-workers.yaml.
// Every driver does the same one visit: open the URL → read title + text → screenshot → hand back the facts of the session
// it used (machine vs the person's browser · profile · who owns the tab), so a run record can show the separation.
// Three faces: observe = each visit returns url/title/text/screenshot + session facts · judge = a typed BrowserDriverError
// code (unavailable · refused · timeout · read-failed · screenshot-failed · provider-error · missing-feature) · repair/hand-off
// = the caller (browser-providers.ts) writes the code to the friction ledger and tries the next provider or leaves a card.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { callDesktopBrowser, desktopBrowserBridgePresent } from '../../tool-runtime/desktop-browser-runtimes.js';
import desktopPolicy from '../../../graphs/policies/desktop-browser-policy.js';

export type BrowserSessionIsolation = 'machine' | 'human' | 'remote';

export interface BrowserSessionFacts {
  readonly [key: string]: unknown;
  readonly provider: string;
  readonly isolation: BrowserSessionIsolation;
  /** Browser profile the visit ran in (Aside: the explicitly chosen one) — null when the browser has no profile notion. */
  readonly profile: string | null;
  /** Who owned the tab/space the visit drove (ego lite TaskSpace ownership · desktop agent tab). */
  readonly ownership: string | null;
  /** Tabs in the driven space that the agent did not open (they are left alone) — null when the browser cannot tell. */
  readonly foreignTabs: number | null;
  /** Visible password fields on the page (a sign-in wall fact · ELANOUS-BROWSER-PROFILES) — absent when not measured. */
  readonly passwordFields?: number;
}

export interface BrowserVisitRequest {
  readonly url: string;
  readonly goal: string;
  /** Absolute path the screenshot is written to. */
  readonly screenshotPath: string;
  readonly preview?: { readonly path: string; readonly ready: () => void };
  readonly timeoutMs: number;
  readonly textMaxChars: number;
  readonly signal?: AbortSignal;
}

export interface BrowserVisitResult {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly screenshotPath: string | null;
  readonly session: BrowserSessionFacts;
}

export type BrowserDriverErrorCode =
  | 'unavailable'
  | 'refused'
  | 'timeout'
  | 'read-failed'
  | 'screenshot-failed'
  | 'provider-error'
  | 'missing-feature';

export class BrowserDriverError extends Error {
  constructor(readonly code: BrowserDriverErrorCode, message: string) {
    super(message);
    this.name = 'BrowserDriverError';
  }
}

export type BrowserProbe = { readonly ok: true } | { readonly ok: false; readonly code: BrowserDriverErrorCode; readonly reason: string };

export interface BrowserDriver {
  readonly provider: string;
  readonly isolation: BrowserSessionIsolation;
  probe(): Promise<BrowserProbe>;
  visit(req: BrowserVisitRequest): Promise<BrowserVisitResult>;
  /** A single Aside REPL for a known-safe, read-only continuation. */
  runSteps?(req: AsideStepsRequest): Promise<AsideStepsResult>;
}

export type AsideReadStep = { readonly index: number; readonly verb: 'open' | 'snapshot' | 'read'; readonly selector?: string; readonly selectors?: Readonly<Record<string, string>> };
export interface AsideStepsRequest { readonly url: string; readonly steps: readonly AsideReadStep[]; readonly timeoutMs: number; readonly maxSelectorChars: number; readonly textMaxChars: number; readonly maxFrames: number; readonly signal?: AbortSignal }
export interface AsideStepsResult { readonly ok: boolean; readonly started: boolean; readonly completed: readonly { index: number; verb: string; output: string }[]; readonly error?: string }

/** Runs inside Aside's page before each continuation step. Unknown or sensitive pages stop. */
export function asidePageSafety(input: { expectedOrigin: string; paymentFields: string[]; paymentFrames: string[]; paymentMarkers: string[]; humanUrls: string[]; humanMarkers: string[]; otpFields: string[]; maxFrames: number }): { ok: boolean; reason?: string } {
  try {
    if (location.origin !== input.expectedOrigin || !['http:', 'https:'].includes(location.protocol)) return { ok: false, reason: 'navigation-changed' };
    const address = location.href.toLowerCase();
    if (input.humanUrls.some(part => address.includes(part.toLowerCase()))) return { ok: false, reason: 'human-action-required' };
    const docs: Document[] = [document];
    for (let i = 0; i < docs.length; i++) {
      if (docs.length > input.maxFrames) return { ok: false, reason: 'page-unverified' };
      for (const frame of Array.from(docs[i]!.querySelectorAll('iframe, frame'))) {
        const element = frame as HTMLIFrameElement;
        const src = (element.src || '').toLowerCase();
        if (input.paymentFrames.some(part => src.includes(part.toLowerCase())) || input.humanUrls.some(part => src.includes(part.toLowerCase()))) return { ok: false, reason: 'human-action-required' };
        if (src && src !== 'about:blank' && new URL(src, location.href).origin !== input.expectedOrigin) return { ok: false, reason: 'page-unverified' };
        try { if (!element.contentDocument) return { ok: false, reason: 'page-unverified' }; docs.push(element.contentDocument); }
        catch { return { ok: false, reason: 'page-unverified' }; }
      }
      const doc = docs[i]!;
      if (doc.querySelector('input[type="password" i]') || (input.otpFields.length && doc.querySelector(input.otpFields.join(',')))) return { ok: false, reason: 'human-action-required' };
      if (input.paymentFields.length && doc.querySelector(input.paymentFields.join(','))) return { ok: false, reason: 'human-action-required' };
      const text = (doc.body?.innerText ?? doc.body?.textContent ?? '').toLowerCase();
      if (input.paymentMarkers.some(marker => text.includes(marker.toLowerCase()))) return { ok: false, reason: 'human-action-required' };
      if (input.humanMarkers.some(marker => text.includes(marker.toLowerCase()))) return { ok: false, reason: 'human-action-required' };
    }
    return { ok: true };
  } catch { return { ok: false, reason: 'page-unverified' }; }
}

// --- process seam ---------------------------------------------------------------------------------------------------

export interface ExecResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
}
export type ExecFn = (command: string, args: readonly string[], opts: { timeoutMs: number; signal?: AbortSignal; onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void }) => Promise<ExecResult>;

export const defaultExec: ExecFn = (command, args, opts) => new Promise((resolve) => {
  if (opts.signal?.aborted) {
    resolve({ stdout: '', stderr: 'Browser visit stopped.', exitCode: null, timedOut: false });
    return;
  }
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  let settled = false;
  const finish = (exitCode: number | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', abort);
    resolve({ stdout, stderr, exitCode, timedOut });
  };
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    resolve({ stdout: '', stderr: err instanceof Error ? err.message : String(err), exitCode: 127, timedOut: false });
    return;
  }
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, opts.timeoutMs);
  const abort = () => child.kill('SIGTERM');
  opts.signal?.addEventListener('abort', abort, { once: true });
  child.stdout?.on('data', (b: Buffer) => {
    const chunk = b.toString('utf8');
    stdout += chunk;
    opts.onOutput?.(chunk, 'stdout');
  });
  child.stderr?.on('data', (b: Buffer) => {
    const chunk = b.toString('utf8');
    stderr += chunk;
    opts.onOutput?.(chunk, 'stderr');
  });
  child.on('error', (err) => { stderr += err.message; finish(127); });
  child.on('close', (code) => finish(code));
});

/** Is `command` on PATH (or an absolute executable)? */
export type WhichFn = (command: string) => string | null;
export const defaultWhich: WhichFn = (command) => (typeof Bun !== 'undefined' ? Bun.which(command) : null);

const RESULT_MARK = 'ELANOUS_BROWSER_RESULT ';
const PREVIEW_MARK = 'ELANOUS_BROWSER_PREVIEW_READY';

/** Find the one marked JSON line a browser script printed. Callers pass stdout and stderr together: ego lite writes the
 *  script's console output to stderr when stdout is not a terminal (seen in the live scene, 12-04). */
export function parseMarkedResult(stdout: string): Record<string, unknown> | null {
  const line = stdout.split('\n').reverse().find((l) => l.startsWith(RESULT_MARK));
  if (!line) return null;
  try {
    const parsed = JSON.parse(line.slice(RESULT_MARK.length)) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function str(v: unknown): string { return typeof v === 'string' ? v : ''; }

function writeShot(path: string, b64: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
}

function execFailure(provider: string, r: ExecResult): BrowserDriverError {
  if (r.timedOut) return new BrowserDriverError('timeout', `${provider} did not finish the visit in time`);
  if (r.exitCode === 127) return new BrowserDriverError('unavailable', `${provider} could not be started: ${r.stderr.trim().slice(0, 200)}`);
  return new BrowserDriverError('provider-error', `${provider} exited ${String(r.exitCode)}: ${(r.stderr || r.stdout).trim().slice(-300)}`);
}

/** A script-reported failure → a typed error ({stage:'read'|'screenshot', error}). */
function stageFailure(provider: string, parsed: Record<string, unknown>): BrowserDriverError | null {
  if (parsed.ok !== false) return null;
  const stage = str(parsed.stage);
  const code: BrowserDriverErrorCode = stage === 'screenshot' ? 'screenshot-failed' : stage === 'read' ? 'read-failed' : 'provider-error';
  return new BrowserDriverError(code, `${provider} ${stage || 'visit'} failed: ${str(parsed.error).slice(0, 300)}`);
}

// --- ego lite ---------------------------------------------------------------------------------------------------------

/** The ego lite script: an agent-owned TaskSpace, one page, read, screenshot, close the space. Inputs are inlined
 *  (ego-browser scripts do not inherit the shell environment). */
export function egoVisitScript(req: Pick<BrowserVisitRequest, 'url' | 'goal' | 'screenshotPath' | 'preview' | 'textMaxChars'>): string {
  const input = JSON.stringify({ url: req.url, name: `elanous: ${req.goal}`.slice(0, 80), shot: req.screenshotPath, preview: req.preview?.path, max: req.textMaxChars });
  return [
    `const IN = ${input};`,
    'const out = (o) => console.log(' + JSON.stringify(RESULT_MARK) + ' + JSON.stringify(o));',
    'const task = await taskSpace(IN.name + " #" + Date.now());',
    'try {',
    '  const page = task.page("p1");',
    '  await page.goto(IN.url);',
    '  if (IN.preview) {',
    '    try { await page.screenshot({ path: IN.preview }); console.log(' + JSON.stringify(PREVIEW_MARK) + '); }',
    '    catch {}',
    '  }',
    '  let title, text;',
    '  try { title = await page.title(); text = await page.evaluate((max) => (document.body ? document.body.innerText : "").slice(0, max), IN.max); }',
    '  catch (e) { out({ ok: false, stage: "read", error: String(e && e.message || e) }); throw e; }',
    '  let shot;',
    '  try { shot = await page.screenshot({ path: IN.shot }); }',
    '  catch (e) { out({ ok: false, stage: "screenshot", error: String(e && e.message || e) }); throw e; }',
    '  const tabs = await task.tabs();',
    '  out({ ok: true, url: await page.url(), title, text, shot, spaceId: task.spaceId, ownership: task.ownership,',
    '        foreignTabs: tabs.filter((t) => t.openedBy !== "agent").length });',
    '} finally {',
    '  await task.finish({ keep: [] }).catch(() => undefined);',
    '}',
  ].join('\n');
}

export function createEgoLiteDriver(opts: { provider: string; command: string; exec?: ExecFn; which?: WhichFn }): BrowserDriver {
  const exec = opts.exec ?? defaultExec;
  const which = opts.which ?? defaultWhich;
  return {
    provider: opts.provider,
    isolation: 'machine',
    async probe() {
      return which(opts.command) ? { ok: true } : { ok: false, code: 'unavailable', reason: `${opts.command} is not installed on this machine` };
    },
    async visit(req) {
      mkdirSync(dirname(req.screenshotPath), { recursive: true });
      const tails = { stdout: '', stderr: '' };
      const preview = req.preview;
      let previewNotified = false;
      const r = await exec(opts.command, ['nodejs', '-e', egoVisitScript(req)], {
        timeoutMs: req.timeoutMs,
        signal: req.signal,
        onOutput: preview && ((chunk, stream) => {
          if (previewNotified) return;
          const data = tails[stream] + chunk;
          tails[stream] = data.slice(-PREVIEW_MARK.length);
          if (data.includes(PREVIEW_MARK)) {
            previewNotified = true;
            preview.ready();
          }
        }),
      });
      const parsed = parseMarkedResult(`${r.stdout}\n${r.stderr}`);
      if (parsed) {
        const failed = stageFailure(opts.provider, parsed);
        if (failed) throw failed;
      }
      if (!parsed) throw r.exitCode === 0 ? new BrowserDriverError('read-failed', `${opts.provider} printed no result: ${(r.stderr || r.stdout).trim().slice(-200)}`) : execFailure(opts.provider, r);
      return {
        url: str(parsed.url) || req.url,
        title: str(parsed.title),
        text: str(parsed.text),
        screenshotPath: str(parsed.shot) || null,
        session: {
          provider: opts.provider,
          isolation: 'machine',
          profile: null,
          ownership: str(parsed.ownership) || null,
          foreignTabs: typeof parsed.foreignTabs === 'number' ? parsed.foreignTabs : null,
        },
      };
    },
  };
}

// --- Aside ------------------------------------------------------------------------------------------------------------

/** The Aside REPL script: open a tab in the chosen profile, read, screenshot as base64 (the REPL sandbox cannot write
 *  outside its artifacts folder), close the tab. */
export function asideVisitScript(req: Pick<BrowserVisitRequest, 'url' | 'textMaxChars'>): string {
  const input = JSON.stringify({ url: req.url, max: req.textMaxChars });
  return [
    `const IN_b = ${input};`,
    'const out_b = (o) => console.log(' + JSON.stringify(RESULT_MARK) + ' + JSON.stringify(o));',
    'const tab_b = await openTab(IN_b.url);',
    'try {',
    '  let title_b, text_b, shot_b, pw_b;',
    '  try { title_b = await tab_b.title(); text_b = (await tab_b.evaluate(() => document.body ? document.body.innerText : "")).slice(0, IN_b.max); }',
    '  catch (e) { out_b({ ok: false, stage: "read", error: String(e && e.message || e) }); throw e; }',
    '  try { pw_b = await tab_b.evaluate(() => [...document.querySelectorAll("input[type=password]")].filter((el) => el.offsetParent !== null).length); } catch (e) { pw_b = null; }',
    '  try { shot_b = Buffer.from(await tab_b.screenshot()).toString("base64"); }',
    '  catch (e) { out_b({ ok: false, stage: "screenshot", error: String(e && e.message || e) }); throw e; }',
    '  out_b({ ok: true, url: tab_b.url(), title: title_b, text: text_b, shotB64: shot_b, passwordFields: pw_b });',
    '} finally {',
    '  await closeTab(tab_b).catch(() => undefined);',
    '}',
  ].join('\n');
}

export function createAsideDriver(opts: {
  provider: string;
  command: string;
  /** The explicitly chosen browser profile. Absent → refused (the default profile is the person's everyday one). */
  profile: string | null;
  account: string | null;
  exec?: ExecFn;
  which?: WhichFn;
}): BrowserDriver {
  const exec = opts.exec ?? defaultExec;
  const which = opts.which ?? defaultWhich;
  return {
    provider: opts.provider,
    isolation: 'human',
    async probe() {
      if (!which(opts.command)) return { ok: false, code: 'unavailable', reason: `${opts.command} is not installed on this machine` };
      if (!opts.profile) return { ok: false, code: 'refused', reason: 'Aside needs an explicitly chosen browser profile (the default profile is never driven)' };
      return { ok: true };
    },
    async runSteps(req) {
      if (!opts.profile) throw new BrowserDriverError('refused', 'Aside needs an explicitly chosen browser profile');
      let url: URL;
      try { url = new URL(req.url); } catch { throw new BrowserDriverError('refused', 'Aside needs a valid page URL'); }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || !req.steps.length ||
          req.steps.some(s => !Number.isSafeInteger(s.index) || s.index < 0 || !['open', 'snapshot', 'read'].includes(s.verb) ||
            (s.selector !== undefined && (typeof s.selector !== 'string' || s.selector.length > req.maxSelectorChars)) ||
            (s.selectors !== undefined && (typeof s.selectors !== 'object' || Array.isArray(s.selectors) || Object.keys(s.selectors).length < 1 || Object.values(s.selectors).some(selector => typeof selector !== 'string' || !selector || selector.length > req.maxSelectorChars))))) {
        throw new BrowserDriverError('refused', 'Aside can only continue known read-only page steps');
      }
      const marker = 'ELANOUS_ASIDE_STEP ';
      const handoff = desktopPolicy.handoff as { payment_field_selectors: string[]; payment_frame_url_parts: string[]; payment_markers: string[]; login_url_parts: string[]; captcha_url_parts: string[]; otp_selectors: string[]; passkey_markers: string[]; conditional_access_markers: string[]; push_markers: string[]; captcha_markers: string[] };
      const data = JSON.stringify({ url: url.href, steps: req.steps, guard: { expectedOrigin: url.origin,
        paymentFields: handoff.payment_field_selectors, paymentFrames: handoff.payment_frame_url_parts,
        paymentMarkers: handoff.payment_markers, humanUrls: [...handoff.login_url_parts, ...handoff.captcha_url_parts],
        humanMarkers: [...handoff.passkey_markers, ...handoff.conditional_access_markers, ...handoff.push_markers, ...handoff.captcha_markers], otpFields: handoff.otp_selectors, maxFrames: req.maxFrames } });
      const script = [
        `const input = ${data};`,
        `const checkPage = ${asidePageSafety.toString()};`,
        `const emit = (value) => console.log(${JSON.stringify(marker)} + JSON.stringify(value));`,
        'const tab = await openTab(input.url);',
        'console.log("ELANOUS_ASIDE_STARTED");',
        'try {',
        '  for (const step of input.steps) {',
        '    const guard = await tab.evaluate(checkPage, input.guard);',
        '    if (!guard || guard.ok !== true) { console.log("ELANOUS_ASIDE_BLOCK " + String(guard && guard.reason || "page-unverified")); throw new Error("Aside page requires the person"); }',
        '    let output;',
        '    if (step.verb === "open") output = tab.url();',
        `    else if (step.verb === "read" && step.selectors) output = JSON.stringify(await tab.evaluate((selectors) => Object.fromEntries(Object.entries(selectors).map(([name, selector]) => { const el = document.querySelector(selector); return [name, el ? (el.innerText || el.textContent || "").slice(0, ${req.textMaxChars}) : null]; })), step.selectors));`,
        `    else output = await tab.evaluate((selector) => { const el = selector ? document.querySelector(selector) : document.body; return el ? (el.innerText || el.textContent || "").slice(0, ${req.textMaxChars}) : ""; }, step.selector || null);`,
        '    emit({ index: step.index, verb: step.verb, output });',
        '  }',
        '} finally { await closeTab(tab).catch(() => undefined); }',
      ].join('\n');
      const r = await exec(opts.command, ['repl', ...(opts.account ? ['--account', opts.account] : []), '--profile', opts.profile, script], { timeoutMs: req.timeoutMs, signal: req.signal });
      const completed: Array<{ index: number; verb: string; output: string }> = [];
      for (const line of `${r.stdout}\n${r.stderr}`.split('\n')) {
        if (!line.startsWith(marker)) continue;
        try {
          const row = JSON.parse(line.slice(marker.length)) as { index?: unknown; verb?: unknown; output?: unknown };
          const expected = req.steps[completed.length];
          if (!expected || row.index !== expected.index || row.verb !== expected.verb || typeof row.output !== 'string') break;
          completed.push({ index: expected.index, verb: expected.verb, output: row.output.slice(0, req.textMaxChars) });
        } catch { break; }
      }
      const combined = `${r.stdout}\n${r.stderr}`.split('\n');
      const started = combined.includes('ELANOUS_ASIDE_STARTED');
      const ok = started && r.exitCode === 0 && !r.timedOut && completed.length === req.steps.length;
      const blocked = combined.find(line => line.startsWith('ELANOUS_ASIDE_BLOCK '))?.slice('ELANOUS_ASIDE_BLOCK '.length);
      const error = blocked === 'human-action-required' ? 'The page needs the person; no protected action was taken.'
        : blocked === 'navigation-changed' || blocked === 'page-unverified' ? 'The page could not be verified; no protected action was taken.'
        : r.timedOut ? 'Aside timed out.' : 'Aside stopped before all steps completed.';
      return { ok, started, completed, ...(ok ? {} : { error }) };
    },
    async visit(req) {
      if (!opts.profile) throw new BrowserDriverError('refused', 'Aside needs an explicitly chosen browser profile (the default profile is never driven)');
      const args = ['repl', ...(opts.account ? ['--account', opts.account] : []), '--profile', opts.profile, asideVisitScript(req)];
      const r = await exec(opts.command, args, { timeoutMs: req.timeoutMs, signal: req.signal });
      if (/unknown option '--profile'|unknown command/i.test(r.stderr)) {
        throw new BrowserDriverError('missing-feature', `${opts.provider} CLI has no profile selection (update Aside): ${r.stderr.trim().slice(0, 200)}`);
      }
      const parsed = parseMarkedResult(`${r.stdout}\n${r.stderr}`);
      if (parsed) {
        const failed = stageFailure(opts.provider, parsed);
        if (failed) throw failed;
      }
      if (r.timedOut || r.exitCode !== 0) throw execFailure(opts.provider, r);
      if (!parsed) throw new BrowserDriverError('read-failed', `${opts.provider} printed no result: ${(r.stderr || r.stdout).trim().slice(-200)}`);
      const b64 = str(parsed.shotB64);
      if (!b64) throw new BrowserDriverError('screenshot-failed', `${opts.provider} returned no screenshot`);
      return {
        url: str(parsed.url) || req.url,
        title: str(parsed.title),
        text: str(parsed.text),
        screenshotPath: writeShot(req.screenshotPath, b64),
        session: { provider: opts.provider, isolation: 'human', profile: opts.profile, ownership: 'agent-tab', foreignTabs: null, ...(typeof parsed.passwordFields === 'number' ? { passwordFields: parsed.passwordFields } : {}) },
      };
    },
  };
}

// --- Elanous desktop built-in browser -------------------------------------------------------------------------------------

export interface DesktopBridgeSeam {
  present(): boolean;
  call(action: 'desktop_browser_open' | 'desktop_browser_snapshot' | 'desktop_browser_screenshot' | 'desktop_browser_state', args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const defaultDesktopSeam: DesktopBridgeSeam = {
  present: desktopBrowserBridgePresent,
  call: (action, args) => callDesktopBrowser(action, args),
};

export function createDesktopBridgeDriver(opts: { provider: string; seam?: DesktopBridgeSeam }): BrowserDriver {
  const seam = opts.seam ?? defaultDesktopSeam;
  const fail = (body: Record<string, unknown>, fallback: BrowserDriverErrorCode): BrowserDriverError => {
    const code = str(body.code);
    const mapped: BrowserDriverErrorCode = code === 'desktop-not-running' ? 'unavailable' : code === 'timeout' ? 'timeout'
      : code === 'refused' || code === 'handed-off' || code === 'human-space' ? 'refused' : fallback;
    return new BrowserDriverError(mapped, `${opts.provider}: ${str(body.error) || str(body.output) || code || 'failed'}`);
  };
  return {
    provider: opts.provider,
    isolation: 'machine',
    async probe() {
      return seam.present() ? { ok: true } : { ok: false, code: 'unavailable', reason: 'the Elanous desktop app (browser bridge) is not running' };
    },
    async visit(req) {
      const opened = await seam.call('desktop_browser_open', { url: req.url });
      if (opened.ok !== true) throw fail(opened, 'provider-error');
      const snap = await seam.call('desktop_browser_snapshot', {});
      if (snap.ok !== true) throw fail(snap, 'read-failed');
      const shot = await seam.call('desktop_browser_screenshot', {});
      if (shot.ok !== true || typeof shot.dataB64 !== 'string') throw fail(shot, 'screenshot-failed');
      const state = await seam.call('desktop_browser_state', {});
      return {
        url: str(snap.url) || str(opened.url) || req.url,
        title: str(snap.title) || str(opened.title),
        text: str(snap.snapshot).slice(0, req.textMaxChars),
        screenshotPath: writeShot(req.screenshotPath, shot.dataB64),
        session: {
          provider: opts.provider,
          isolation: 'machine',
          profile: null,
          ownership: state.agentTab === false ? null : 'agent-tab',
          // The person's tab is a separate space in the pane — never driven, so nothing foreign in the agent tab.
          foreignTabs: 0,
        },
      };
    },
  };
}

// --- cloud overflow provider ------------------------------------------------------------------------------------------

/** The overflow provider adapter contract (one per provider shim, kept tiny):
 *    POST {endpoint}/v1/tasks {url, goal}            → {id}
 *    GET  {endpoint}/v1/tasks/{id}                   → {status: 'running'|'done'|'failed', frameB64?, result?: {url,title,text,screenshotB64}, error?, minutes?}
 *  An optional frameB64 on a running poll feeds the worker's live preview; the final screenshot is also its last frame.
 *    POST {endpoint}/v1/tasks/{id}/stop              (best effort)
 *  A concrete cloud browser (Browser Use Cloud, …) is reached through a shim speaking this; the key is injected, never stored. */
export function createCloudHttpDriver(opts: {
  provider: string;
  endpoint: string | null;
  token: string | null;
  pollMs: number;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
}): BrowserDriver & { lastMinutes(): number | null } {
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  let minutes: number | null = null;
  const headers = (): Record<string, string> => ({ 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) });
  const base = (opts.endpoint ?? '').replace(/\/+$/, '');
  return {
    provider: opts.provider,
    isolation: 'remote',
    lastMinutes: () => minutes,
    async probe() {
      return opts.endpoint ? { ok: true } : { ok: false, code: 'unavailable', reason: 'no cloud browser provider is configured (overflow slot empty)' };
    },
    async visit(req) {
      if (!opts.endpoint) throw new BrowserDriverError('unavailable', 'no cloud browser provider is configured (overflow slot empty)');
      const deadline = Date.now() + req.timeoutMs;
      let created: Response;
      try {
        created = await fetchImpl(`${base}/v1/tasks`, { method: 'POST', headers: headers(), body: JSON.stringify({ url: req.url, goal: req.goal }) });
      } catch (err) {
        throw new BrowserDriverError('unavailable', `${opts.provider} unreachable: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!created.ok) throw new BrowserDriverError('provider-error', `${opts.provider} refused the task: HTTP ${created.status}`);
      const id = str(((await created.json().catch(() => ({}))) as { id?: unknown }).id);
      if (!id) throw new BrowserDriverError('provider-error', `${opts.provider} returned no task id`);
      for (;;) {
        if (req.signal?.aborted || Date.now() > deadline) {
          void fetchImpl(`${base}/v1/tasks/${encodeURIComponent(id)}/stop`, { method: 'POST', headers: headers() }).catch(() => undefined);
          throw new BrowserDriverError('timeout', `${opts.provider} task ${id} did not finish in time`);
        }
        const res = await fetchImpl(`${base}/v1/tasks/${encodeURIComponent(id)}`, { headers: headers() }).catch(() => null);
        const body = res && res.ok ? (await res.json().catch(() => null)) as Record<string, unknown> | null : null;
        if (body && typeof body.minutes === 'number') minutes = body.minutes;
        if (body?.status === 'running' && req.preview && typeof body.frameB64 === 'string' && body.frameB64) {
          writeShot(req.preview.path, body.frameB64);
          req.preview.ready();
        }
        if (body?.status === 'done') {
          const result = (body.result ?? {}) as Record<string, unknown>;
          const b64 = str(result.screenshotB64);
          if (!b64) throw new BrowserDriverError('screenshot-failed', `${opts.provider} returned no screenshot`);
          if (req.preview) {
            writeShot(req.preview.path, b64);
            req.preview.ready();
          }
          return {
            url: str(result.url) || req.url,
            title: str(result.title),
            text: str(result.text).slice(0, req.textMaxChars),
            screenshotPath: writeShot(req.screenshotPath, b64),
            session: { provider: opts.provider, isolation: 'remote', profile: null, ownership: 'provider', foreignTabs: null },
          };
        }
        if (body?.status === 'failed') throw new BrowserDriverError('provider-error', `${opts.provider} task failed: ${str(body.error).slice(0, 300)}`);
        await sleep(opts.pollMs);
      }
    },
  };
}
