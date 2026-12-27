import { OLD_RECIPE_GUIDE, isOldRecipe, readRecipe } from '../browser-shared/recipe.js';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseDocument } from 'yaml';
import policy from '../../graphs/policies/desktop-browser-policy.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { bindRecipeBridge } from './desktop-browser-runtimes.js';

const { credentials, credential_recipe: limits } = policy as {
  credentials: { id_prefix: string; password_suffix: string };
  credential_recipe: { max_steps: number; handoff_wait_ms: number; poll_ms: number };
};
const clamp = (n: number, min: number, max: number) =>
  Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : min;

type Step = { verb: 'open'; url: string } | { verb: 'handoff' }
  | { verb: 'fill' | 'capture'; secretRef: string; selector: string };

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('Credential recipe refused');
}

function fields<K extends string>(value: unknown, ...keys: K[]): asserts value is Record<K, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
}

// Validate the complete program before the first action. No paths, interpolation, raw values or page reads.
function load(name: string): Step[] {
  check(/^[a-zA-Z0-9][\w-]*$/.test(name));
  const root = realpathSync(getElanousConfigDir());
  const file = join(root, 'recipes', 'credentials', name + '.yaml');
  check(realpathSync(file) === file && lstatSync(file).isFile());
  const doc = parseDocument(readFileSync(file, 'utf8'), { logLevel: 'silent' });
  check(!doc.errors.length && !doc.warnings.length);
  const recipe: unknown = doc.toJS({ maxAliasCount: 0 });
  if (isOldRecipe(recipe)) throw new Error(OLD_RECIPE_GUIDE);
  fields(recipe, 'kind', 'schema', 'steps');
  readRecipe(recipe, 'credential');
  check(Array.isArray(recipe.steps));
  check(recipe.steps.length && recipe.steps.length <= clamp(limits.max_steps, 1, 256));
  check(recipe.steps.some((step: unknown) => step && typeof step === 'object' && 'verb' in step && step.verb === 'capture'));
  let site = '';
  return recipe.steps.map((step: unknown): Step => {
    check(step && typeof step === 'object' && 'verb' in step);
    const { verb } = step;
    if (verb === 'open') {
      fields(step, 'url', 'verb');
      check(typeof step.url === 'string');
      const url = new URL(step.url);
      check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash);
      site = credentials.id_prefix + url.hostname;
      return { verb, url: url.href };
    }
    check(site);
    if (verb === 'handoff') {
      fields(step, 'verb');
      return { verb };
    }
    check(verb === 'fill' || verb === 'capture');
    fields(step, 'secretRef', 'selector', 'verb');
    const { secretRef, selector } = step;
    check(typeof selector === 'string' && selector.trim() && typeof secretRef === 'string');
    const prefix = site + ':';
    check(secretRef.startsWith(prefix) && /^[A-Za-z][\w.-]*$/.test(secretRef.slice(prefix.length)));
    if (verb === 'fill') check(secretRef === site + credentials.password_suffix);
    return { verb, secretRef, selector };
  });
}

type Reply = Record<string, unknown>;
const mode = (r: Reply) => (r.handoff as { mode?: unknown } | undefined)?.mode;

export async function runCredentialRecipe(input: Record<string, unknown>) {
  let step = 0;
  let code = 'invalid-recipe';
  const captured: string[] = [];
  let auditFailed = false;
  try {
    const { name, instance: selected, spaceMember, tabId, cursorMember, callId } = input;
    check(typeof name === 'string' && (selected === undefined || typeof selected === 'string'));
    const steps = load(name);
    code = 'desktop-unavailable';
    const send = bindRecipeBridge(selected);
    const call = async (tool: Parameters<typeof send>[0], args: Reply = {}) => {
      const reply = await send(tool, { spaceMember, ...(tabId !== undefined && { tabId }), cursorMember, callId, ...args });
      check(reply.ok === true);
      if (reply.auditFailed === true) auditFailed = true;
      return reply;
    };
    const state = await call('desktop_browser_state', { credentialRecipe: true });
    code = 'vault-handles-unavailable';
    check(state.captureSupported === true);
    code = 'handoff-pending';
    check(mode(state) === 'idle' || mode(state) === 'agent');

    let origin = '';
    for (const action of steps) {
      step++;
      code = 'step-refused';
      if (action.verb === 'fill' || action.verb === 'capture') {
        const { verb, secretRef, selector } = action;
        const tool = verb === 'fill' ? 'desktop_browser_fill_credential' : 'desktop_browser_capture_secret';
        const receipt = await call(tool, { secretRef, selector });
        check(receipt.operation === verb && receipt.secretRef === secretRef && receipt.site === origin);
        if (verb === 'capture') captured.push(secretRef);
        continue;
      }
      let reply: Reply;
      if (action.verb === 'open') {
        origin = new URL(action.url).origin;
        reply = await call('desktop_browser_open', { url: action.url });
        // Protected tabs expose only their origin. The desktop checks the exact document grant on transfer.
        check((reply.url === action.url || reply.url === origin) && reply.loading !== true);
        if (!reply.handoff || mode(reply) === 'agent' || mode(reply) === 'idle') continue;
      } else {
        reply = await call('desktop_browser_handoff');
      }
      code = 'handoff-pending';
      check(mode(reply) === 'handed-off');
      const deadline = performance.now() + clamp(limits.handoff_wait_ms, 1000, 3600000);
      do {
        reply = await call('desktop_browser_state');
        check(performance.now() < deadline);
        if (mode(reply) === 'returned') break;
        check(mode(reply) === 'handed-off');
        await delay(clamp(limits.poll_ms, 100, 10000));
      } while (true);
      const resumed = await call('desktop_browser_takeover');
      check(mode(resumed) === 'agent' && typeof resumed.url === 'string' && new URL(resumed.url).origin === origin);
    }
    return { ok: true, captured, ...(auditFailed ? { auditFailed } : {}) };
  } catch (error) {
    if (error instanceof Error && error.message === OLD_RECIPE_GUIDE) return { ok: false, code: 'old-recipe-format', message: OLD_RECIPE_GUIDE, step, captured };
    // Parser diagnostics and desktop errors can contain source lines, page text or values.
    return { ok: false, code, step, captured, ...(auditFailed ? { auditFailed } : {}) };
  }
}
