import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sayWhileWaiting } from '../browser-shared/browser-steps.js';

type Reply = Record<string, unknown>;
type Invoke = (verb: string, args: Reply) => Promise<Reply>;

/** Trusted local TypeScript function body, not a sandbox. All browser calls share one ordered queue. */
export async function runBrowserScript(path: string, names: Iterable<string>, invoke: Invoke, instance?: string, runId: string = randomUUID(),
  waiting?: { afterMs: number; say(text: string): void }) {
  const actorId = randomUUID();
  const results: Array<{ verb: string; ms: number; result: Reply }> = [];
  let failed = false;
  let closed = false;
  let queue = Promise.resolve();
  const browser = Object.create(null) as Record<string, (args?: Reply) => Promise<Reply>>;
  for (const verb of names) browser[verb] = (args = {}) => {
    const pending = queue.then(async () => {
      if (closed || failed) throw new Error('Browser script stopped');
      let result: Reply;
      const startedAt = performance.now();
      const call = (input: Reply): Promise<Reply> => waiting
        ? sayWhileWaiting(`step ${results.length + 1} (${verb})`, waiting.afterMs, waiting.say, () => invoke(verb, input)) : invoke(verb, input);
      try {
        result = !args || typeof args !== 'object' || Array.isArray(args)
          ? { ok: false, code: 'bad-request', output: 'Check --args against the schema in --help.' }
          : await call({ ...args, ...(instance ? { instance } : {}), runId, actorId });
      } catch { result = { ok: false, code: 'browser-unavailable' }; }
      results.push({ verb, ms: Math.round(performance.now() - startedAt), result });
      if (typeof result.instance === 'string') instance ??= result.instance;
      if (result.ok !== true || (result.handoff as { mode?: string })?.mode === 'handed-off') {
        failed = true;
        throw new Error('Browser action failed or needs human action');
      }
      return result;
    });
    queue = pending.then(() => {}, () => { failed = true; });
    return pending;
  };
  try {
    const source = readFileSync(path === '-' ? 0 : path, 'utf8');
    const code = new Bun.Transpiler({ loader: 'ts', target: 'bun' })
      .transformSync(`async function script(browser) {\n${source}\n}`);
    const script = new Function(`${code}\nreturn script;`)() as (api: typeof browser) => Promise<void>;
    await script(Object.freeze(browser));
  } catch { failed = true; }
  await queue;
  closed = true;
  return { ok: !failed, ...(failed ? { code: 'script-stopped' } : {}), runId, actorId, results };
}
