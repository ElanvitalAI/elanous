import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { maxSteps, pollMs, waitMs } from '../browser-shared/web-demo.js';
import { webOrigin } from '../browser-shared/page-trust.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { recipeSigningKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';

type Step = { verb: 'click' | 'type'; target: string };
type Revision = {
  schema: 'recipe@1'; kind: 'web'; name: string; source: 'person'; origin: string;
  revision: number; steps: Step[]; diff?: { step: number; before: Step; after: Step };
};
export interface DemoDeps {
  root: string;
  signingKey: string;
  bindings?: () => unknown;
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export async function browserDemo(action: string, name: string, options: { instance?: string; step?: string }, deps?: DemoDeps) {
  check(['record', 'repeat', 'correct'].includes(action) && /^[A-Za-z][\w-]*$/.test(name), 'Choose record, repeat or correct and a recipe name.');
  const dir = join(deps?.root ?? getElanousConfigDir(), 'recipes', 'web');
  const path = join(dir, name + '.json');
  const key = deps?.signingKey ?? await recipeSigningKey(action === 'record');
  check(key, 'Recipe signing key unavailable.');
  const sign = (body: Revision) => createHmac('sha256', key).update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex');
  const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const history: { body: Revision; sig: string }[] = previous === null ? [] : JSON.parse(previous);
  check(Array.isArray(history) && history.every(({ body, sig }, i) =>
    body.name === name && body.revision === i + 1 && sig === sign(body)), 'Invalid recipe history or signature.');
  const base = history.at(-1)?.body;
  check(action === 'record' ? previous === null : base, 'Record a new name or use an existing recipe for repeat or correct.');
  const index = Number(options.step) - 1;
  const before = base?.steps[index];
  if (action === 'correct') check(before, 'Choose a valid one-based --step to replace.');

  const send = bindRecipeBridge(options.instance);
  const state = await send('desktop_browser_state', { webDemo: true });
  const origin = webOrigin(state.url);
  check(state.ok && state.webDemoSupported && origin && !state.loading && (!base || base.origin === origin),
    'Open the recipe site in an available desktop agent tab.');
  if (base && action === 'repeat') {
    const fields = base.steps.filter(s => s.verb === 'type');
    const row = fields.length ? (deps?.bindings ?? (() => JSON.parse(readFileSync(0, 'utf8'))))() : {};
    check(row && typeof row === 'object' && fields.every(s => Object.hasOwn(row, s.target) &&
      typeof (row as Record<string, unknown>)[s.target] === 'string'), 'Supply all field bindings as a JSON object on stdin.');
    for (const [i, step] of base.steps.entries()) {
      const args = { selector: `[data-el="${step.target}"]`, recipeOrigin: origin };
      const result = step.verb === 'click' ? await send('desktop_browser_click', args)
        : await send('desktop_browser_type', { ...args, text: (row as Record<string, string>)[step.target], clear: true });
      check(result.ok && !result.confirmation && !result.handoff && webOrigin(result.url) === origin &&
        (step.verb === 'click' ? result.clicked : result.into) === args.selector,
        `Stopped at step ${i + 1}. Review the tab and any pending confirmation.`);
    }
    return { revision: base.revision, completed: base.steps.length };
  }

  const demoId = randomUUID();
  const start = await send('desktop_browser_handoff', { demoId });
  check(start.ok && start.recording && webOrigin(start.url) === origin, 'Recording unavailable on this tab.');
  const deadline = performance.now() + waitMs;
  for (;;) {
    const reply = await send('desktop_browser_state', {});
    const mode = (reply.handoff as { mode?: string })?.mode;
    check(reply.ok && performance.now() < deadline, 'Recording expired. Check the tab before retrying.');
    if (mode === 'returned') break;
    check(mode === 'handed-off', 'Recording interrupted.');
    await delay(pollMs);
  }
  const end = await send('desktop_browser_takeover', { demoId });
  const observed = end.observed;
  check(end.ok && webOrigin(end.url) === origin && Array.isArray(observed) && observed.length && observed.length <= maxSteps,
    'No complete demonstration. Use one document with data-el targets.');
  const steps: Step[] = observed.map(({ verb, target }) => {
    check((verb === 'click' || verb === 'type') && typeof target === 'string' && /^[A-Za-z][\w.-]*$/.test(target), 'Invalid target.');
    return { verb, target };
  });
  const body: Revision = { schema: 'recipe@1', kind: 'web', name, source: 'person', origin, revision: history.length + 1, steps };
  if (base && before) {
    const after = steps[0]!;
    check(steps.length === 1 && before.verb === after.verb && before.target !== after.target, 'Demonstrate one changed target of the same kind.');
    body.steps = base.steps.slice();
    body.steps[index] = after;
    body.diff = { step: index + 1, before, after };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = acquireLockSync(path + '.lock', { breakDeadHolder: true });
  const tmp = path + '.' + randomUUID();
  try {
    check((existsSync(path) ? readFileSync(path, 'utf8') : null) === previous, 'Recipe changed. Review the latest revision.');
    writeFileSync(tmp, JSON.stringify([...history, { body, sig: sign(body) }]), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    release();
    rmSync(tmp, { force: true });
  }
  return body;
}
