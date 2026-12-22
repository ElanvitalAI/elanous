// Values stay in the browser process. Only provider/host/result cross the CLI boundary.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import raw from '../../graphs/policies/auth-device.yaml';

export interface Recipe { command?: string[]; status: string[]; signed_in: string; unset: string[]; allowed_origins: string[]; code_pattern: string; code_selector: string; buttons: string[]; continue_buttons: string[] }
export const devicePolicy = raw as { daily_attempt_cap: number; timeout_ms: number; poll_ms: number; output_limit: number; local_hosts: string[]; ssh_args: string[]; remote_path: string; challenge: string; providers: Record<string, Recipe> };
const clamp = (n: number, lo: number, hi: number) => Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : lo;
export const deviceAttemptCap = () => clamp(devicePolicy.daily_attempt_cap, 1, 20);
export const deviceTimeout = () => clamp(devicePolicy.timeout_ms, 1000, 600000);
export const devicePoll = () => clamp(devicePolicy.poll_ms, 20, 5000);
export type Result = 'signed-in' | 'refused' | 'handoff' | 'failed' | 'daily-cap' | 'busy' | 'unsupported';
export interface DevicePage { approve(url: string, code: string, recipe: Recipe): Promise<Result>; close(): void }
export interface Session { output(): string; done: Promise<number | null>; close(): void }
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
export function startDeviceCli(host: string, args: string[], unset: string[]): Session {
  const env: NodeJS.ProcessEnv = { ...process.env, BROWSER: 'true', GH_BROWSER: 'true', NO_COLOR: '1' };
  for (const key of unset) delete env[key];
  const script = `export PATH=${quote(devicePolicy.remote_path)}:$PATH; unset ${unset.join(' ')}; export BROWSER=true GH_BROWSER=true NO_COLOR=1; exec ${args.map(quote).join(' ')}`;
  const local = devicePolicy.local_hosts.includes(host);
  const child = spawn(local ? args[0]! : 'ssh', local ? args.slice(1) : [...devicePolicy.ssh_args, host, script], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-clamp(devicePolicy.output_limit, 1024, 65536)); };
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  child.stdin.on('error', () => undefined);
  child.stdin.write('\n'); // gh's browser-open prompt; never a secret.
  const close = () => { child.kill('SIGKILL'); output = ''; };
  const timer = setTimeout(close, deviceTimeout());
  const done = new Promise<number | null>(resolve => {
    child.once('error', () => { clearTimeout(timer); resolve(null); });
    child.once('close', code => { clearTimeout(timer); resolve(code); });
  });
  return { output: () => output.replace(/\x1b\[[0-9;]*m/g, ''), done, close };
}
export function allowedDeviceUrl(url: string, recipe: Recipe): boolean {
  try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && recipe.allowed_origins.includes(u.origin); } catch { return false; }
}
export async function runDeviceAuth(provider: string, host: string, root: string, page: DevicePage, start = startDeviceCli) {
  const recipe = Object.hasOwn(devicePolicy.providers, provider) ? devicePolicy.providers[provider] : undefined;
  if (!recipe || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(host)) return { result: 'refused' as Result };
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'device-auth.jsonl'), lock = join(root, provider + '.lock');
  const day = new Date().toISOString().slice(0, 10);
  const row = (result: string) => appendFileSync(file, JSON.stringify({ day, provider, host, result }) + '\n', { mode: 0o600 });
  try { mkdirSync(lock); } catch { row('busy'); return { result: 'busy' as Result }; }
  let result: Result = 'failed', cli: Session | undefined, probe: Session | undefined;
  try {
    let history = '';
    try { history = readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const attempts = history.split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(r => r.day === day && r.provider === provider && r.result === 'started').length;
    if (attempts >= deviceAttemptCap()) return { result: result = 'daily-cap' };
    row('started'); // Durable reservation before spawning, including across browser instances.
    if (!recipe.command) return { result: result = 'unsupported' };
    cli = start(host, recipe.command, recipe.unset);
    let exited = false; void cli.done.then(() => { exited = true; });
    const until = Date.now() + deviceTimeout();
    let url: string | undefined, code: string | undefined;
    while (Date.now() < until) {
      const text = cli.output();
      url = text.match(/https:\/\/[^\s<>"'\x1b]+/)?.[0];
      code = new RegExp(recipe.code_pattern).exec(text)?.[1];
      if (url && code || exited) break;
      await new Promise(resolve => setTimeout(resolve, devicePoll()));
    }
    if (!url || !code || !allowedDeviceUrl(url, recipe)) return { result: result = 'refused' };
    result = await page.approve(url, code, recipe);
    if (result !== 'signed-in' && result !== 'handoff') return { result };
    const handoff = result === 'handoff';
    if (await cli.done !== 0) return { result: result = handoff ? 'handoff' : 'failed' };
    probe = start(host, recipe.status, recipe.unset);
    result = await probe.done === 0 && new RegExp(recipe.signed_in, 'i').test(probe.output()) ? 'signed-in' : 'failed';
    return { result };
  } catch { return { result: result = 'failed' }; }
  finally { cli?.close(); probe?.close(); page.close(); try { row(result); } finally { rmdirSync(lock); } }
}

// Runs inside a private page, never returns page text or a code. Exact match before any consent click.
export function devicePageStep(recipe: Recipe, code: string, matched: boolean): string {
  return `(() => {
    const r = ${JSON.stringify(recipe)}, expected = ${JSON.stringify(code)};
    if (!r.allowed_origins.includes(location.origin)) return 'refused';
    if (document.querySelector('input[type="password"], iframe[src*="captcha"]') || [...document.querySelectorAll('[autocomplete="one-time-code"]')].some(f => !f.matches(r.code_selector)) ||
        new RegExp(${JSON.stringify(devicePolicy.challenge)}, 'i').test(document.body.innerText || document.body.textContent)) return 'handoff';
    const fields = [...document.querySelectorAll(r.code_selector)].filter(f => f.getClientRects().length);
    const norm = s => s.replace(/[-\\s]/g, '').toUpperCase();
    let matched = ${JSON.stringify(matched)};
    if (fields.length > 1) return 'handoff';
    if (fields.length === 1) {
      const f = fields[0];
      if (f instanceof HTMLInputElement && !f.value && !f.disabled && !f.readOnly) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, expected);
        f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (norm(f.value || f.textContent || '') !== norm(expected)) return 'refused';
      matched = true;
    }
    if (!matched) return 'handoff';
    const buttons = [...document.querySelectorAll('button, input[type="submit"]')].filter(b => b.getClientRects().length && !b.disabled && r.buttons.includes((b.innerText || b.textContent || b.value).trim()));
    if (buttons.length !== 1) return 'handoff';
    const label = (buttons[0].innerText || buttons[0].textContent || buttons[0].value).trim();
    buttons[0].click(); return r.continue_buttons.includes(label) ? 'matched' : 'approved';
  })()`;
}
