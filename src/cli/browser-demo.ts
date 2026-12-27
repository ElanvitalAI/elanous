import { signRecipeBody } from '../browser-shared/recipe-signing.js';
import { OLD_RECIPE_GUIDE, isOldRecipe, readRecipe } from '../browser-shared/recipe.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { maxSteps, pollMs, waitMs } from '../browser-shared/web-demo.js';
import { webOrigin } from '../browser-shared/page-trust.js';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { recipeSigningKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { bindCompanionRecipe } from '../browser-companion/recipe-bridge.js';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';

type Step = { verb: 'click' | 'type'; target: string };
export type Revision = {
  schema: 'recipe@1'; kind: 'web'; name: string; source: 'person'; origin: string;
  captureManifest?: unknown;
  revision: number; steps: Step[]; diff?: { step: number; before: Step; after: Step };
};
export interface DemoDeps {
  root?: string;
  signingKey?: string;
  bindings?: () => unknown;
  shareFetch?: (request: Request) => Promise<Response>;
  fleetHosts?: () => Promise<readonly string[]> | readonly string[];
  sendHost?: (host: string, tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Scoped bridge for isolated harnesses; production uses the selected desktop bridge. */
  bindBridge?: () => (tool: import('../tool-runtime/desktop-browser-catalog.js').DesktopBrowserToolName, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function preflightSheet(fields: Step[], sheet: boolean | undefined, bindings?: () => unknown): Record<string, string>[] {
  const input = fields.length || sheet ? (bindings ?? (() => JSON.parse(readFileSync(0, 'utf8'))))() : {};
  const rows: unknown[] = sheet && Array.isArray(input) ? input : [input];
  check(!sheet || (Array.isArray(input) && input.length > 0), 'Supply a nonempty JSON array of sheet rows on stdin.');
  // Preflight the whole sheet: an invalid later row must not cause a partial batch.
  for (const [index, row] of rows.entries()) {
    check(row && typeof row === 'object' && !Array.isArray(row) && fields.every(s => Object.hasOwn(row, s.target) &&
      typeof (row as Record<string, unknown>)[s.target] === 'string'),
      `Supply all field bindings as strings in row ${index + 1}.`);
    for (const field of fields) {
      check(!sheet || (row as Record<string, string>)[field.target] !== '',
        `Empty required cell "${field.target}" in row ${index + 1}.`);
    }
  }
  return rows as Record<string, string>[];
}

async function executeRecipeRow(
  steps: Step[],
  origin: string,
  row: Record<string, string>,
  send: (tool: 'desktop_browser_click' | 'desktop_browser_type', args: Record<string, unknown>) => Promise<Record<string, unknown>>,
  onStep: () => void,
  contextLabel: string,
  companionTab?: string,
  receiptContext?: { runId: string; actorId: string },
) {
  for (const [i, step] of steps.entries()) {
    const args = {
      selector: `[data-el="${step.target}"]`,
      recipeOrigin: origin,
      ...(receiptContext ?? {}),
    };
    const result = step.verb === 'click' ? await send('desktop_browser_click', args)
      : await send('desktop_browser_type', { ...args, text: row[step.target], clear: true });
    const detail = typeof result.error === 'string' && result.error ? result.error : null;
    const guidance = companionTab !== undefined
      ? `Reopen ${origin} and share tab ${companionTab} («Share this tab») in the Elanous side panel before retrying.`
      : 'Review the tab and any pending confirmation before retrying.';
    const sep = detail ? (/[.!?]$/.test(detail) ? ' ' : '. ') : ' ';
    check(result.ok && !result.confirmation && !result.handoff && webOrigin(result.url) === origin &&
      (step.verb === 'click' ? result.clicked : result.into) === args.selector,
      `Stopped at ${contextLabel}, step ${i + 1}${detail ? `: ${detail}` : '.'}${sep}${guidance}`);
    onStep();
  }
}

export async function browserDemo(action: string, name: string, options: { instance?: string; step?: string; revision?: string; companionTab?: string; sheet?: boolean; fleet?: boolean; org?: string; digest?: string }, deps?: DemoDeps) {
  check(['record', 'repeat', 'correct', 'diff', 'share', 'import'].includes(action) && /^[A-Za-z][\w-]*$/.test(name), 'Choose record, repeat, correct, diff, share or import and a recipe name.');
  check(!options.sheet || action === 'repeat', '--sheet is only available for repeat.');
  check(!options.fleet || (action === 'repeat' && options.sheet), '--fleet is only available for repeat --sheet.');
  check(!options.fleet || (options.instance === undefined && options.companionTab === undefined),
    '--fleet cannot be combined with --instance or --companion-tab.');
  const recipeRoot = deps?.root ?? getElanousConfigDir();
  const dir = join(recipeRoot, 'recipes', 'web');
  const path = join(dir, name + '.json');
  const previous = existsSync(path) ? readFileSync(path, 'utf8') : null;
  const history: { body: Revision; sig: string }[] = previous === null ? [] : JSON.parse(previous);
  check(!isOldRecipe(history) && !(Array.isArray(history) && history.some(row => isOldRecipe(row?.body ?? row))), OLD_RECIPE_GUIDE);
  const key = deps?.signingKey ?? await recipeSigningKey(action === 'record' || action === 'import');
  check(key, 'Recipe signing key unavailable.');
  const sign = (body: Revision) => signRecipeBody(body, key);
  check(Array.isArray(history) && history.every(({ body, sig }, i) =>
    readRecipe(body, 'web') && body.name === name && body.revision === i + 1 && sig === sign(body)), 'Invalid recipe history or signature.');
  const base = history.at(-1)?.body;
  if (action === 'share' || action === 'import') {
    const { exchangeRecipe } = await import('../rtcu/recipe-share-org.js');
    check(action === 'share' ? base : previous === null, 'Share an existing recipe or import under an unused name.');
    const result = await exchangeRecipe(action, name, options, base, recipeRoot, deps?.shareFetch);
    if (result.body) {
      const body = result.body;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(path, JSON.stringify([{ body, sig: sign(body) }]), { flag: 'wx', mode: 0o600 });
      debug.log('browser.demo', 'recipe-imported', { org: options.org, digest: result.digest });
    }
    return { org: options.org, digest: result.digest, action };
  }
  check(action === 'record' ? previous === null : base, 'Record a new name or use an existing recipe for repeat or correct.');
  if (action === 'diff') {
    const revision = options.revision === undefined ? base!.revision : Number(options.revision);
    check(Number.isSafeInteger(revision) && revision > 0 && revision <= history.length,
      'Revision unavailable. Choose a saved revision.');
    const current = history[revision - 1]!.body;
    const prior = history[revision - 2]?.body;
    const changes = current.steps.flatMap((after, index) => {
      const before = prior?.steps[index];
      return before?.verb === after.verb && before.target === after.target ? [] : [{ step: index + 1, before, after }];
    });
    const title = prior ? `Recipe ${name}: r${prior.revision} -> r${revision}` : `Recipe ${name}: r1 (initial revision)`;
    const text = [title, ...changes.flatMap(({ step, before, after }) => [
      `Step ${step}`, ...(before ? [`- ${before.verb} ${before.target}`] : []), `+ ${after.verb} ${after.target}`,
    ]), ...(changes.length ? [] : ['No changes.'])].join('\n');
    debug.log('browser.demo', 'diff-viewed', { name, revision, fromRevision: prior?.revision ?? null, changes: changes.length });
    return { kind: 'recipe-diff', name, revision, fromRevision: prior?.revision ?? null, changes, text };
  }
  let index = Number(options.step) - 1;
  let before = base?.steps[index];
  if (action === 'correct' && options.step !== undefined) check(before, 'Choose a valid one-based --step to replace.');

  if (base && action === 'repeat' && options.fleet) {
    const fields = base.steps.filter(s => s.verb === 'type');
    const rows = preflightSheet(fields, true, deps?.bindings);
    const hosts = [...new Set((await deps?.fleetHosts?.()) ?? [])];
    check(hosts.length > 0 && deps?.sendHost, 'No eligible browser fleet hosts available.');
    const sendHost = deps.sendHost;
    const batchId = randomUUID();
    type FleetReceipt = { runId: string; row: number; host: string; revision: number; completed: number; status: string };
    const receipts: (FleetReceipt | undefined)[] = new Array(rows.length);
    let next = 0;
    await Promise.all(hosts.map(async host => {
      while (true) {
        const index = next++;
        if (index >= rows.length) break;
        const receipt: FleetReceipt = { runId: `${batchId}:${index + 1}`, row: index + 1, host, revision: base.revision, completed: 0, status: 'failed' };
        const send = (tool: string, args: Record<string, unknown>) => sendHost(host, tool, args);
        try {
          let state = await send('desktop_browser_state', { webDemo: true });
          if (state.ok && webOrigin(state.url) !== base.origin) {
            const opened = await send('desktop_browser_open', { url: base.origin });
            check(opened.ok, `Host ${host} failed to open recipe origin at row ${index + 1}.`);
            state = await send('desktop_browser_state', { webDemo: true });
          }
          check(state.ok && state.webDemoSupported && webOrigin(state.url) === base.origin && !state.loading &&
            (state.readiness as { ready?: boolean } | undefined)?.ready !== false,
            `Host ${host} is not ready for ${base.origin} at row ${index + 1}.`);
          await executeRecipeRow(base.steps, base.origin, rows[index]!, send, () => { receipt.completed++; }, `row ${index + 1} on ${host}`, undefined, {
            runId: receipt.runId,
            actorId: `recipe:${name}`,
          });
          receipt.status = 'ok';
        } catch {
          break;
        } finally {
          receipts[index] = receipt;
        }
      }
    }));
    const attempted = receipts.filter((r): r is FleetReceipt => r !== undefined);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const runsPath = join(dir, name + '.runs.jsonl');
    const release = acquireLockSync(runsPath + '.lock', { breakDeadHolder: true });
    try {
      appendFileSync(runsPath, attempted.map(r => JSON.stringify(r) + '\n').join(''), { mode: 0o600 });
    } finally {
      release();
    }
    for (const receipt of attempted) debug.log('browser.demo', 'sheet-row', receipt);
    const failed = attempted.filter(r => r.status !== 'ok');
    check(failed.length === 0, `Fleet batch ${batchId} failed on ${failed.length} row(s): ${failed.map(r => `row ${r.row} (${r.host})`).join(', ')}.`);
    return { revision: base.revision, completed: base.steps.length, batchId, hosts: [...new Set(attempted.map(r => r.host))], receipts: attempted };
  }

  check(options.companionTab === undefined || (action === 'repeat' && options.instance === undefined),
    'Use --companion-tab only for repeat, without --instance.');
  const send = options.companionTab === undefined ? (deps?.bindBridge?.() ?? bindRecipeBridge(options.instance))
    : bindCompanionRecipe(Number(options.companionTab));
  const state = await send('desktop_browser_state', { webDemo: true, ...(base ? { origin: base.origin } : {}) });
  if ((state.readiness as { ready?: boolean } | undefined)?.ready === false) {
    debug.log('browser.demo', 'companion-not-ready', state.readiness as Record<string, unknown>);
    throw new Error(JSON.stringify(state.readiness));
  }
  const origin = webOrigin(state.url);
  check(state.ok && state.webDemoSupported && origin && !state.loading && (!base || base.origin === origin),
    typeof state.error === 'string' && state.error
      ? state.error
      : options.companionTab !== undefined && base
        ? `Reopen ${base.origin} and share tab ${options.companionTab} («Share this tab») in the Elanous side panel, then retry.`
        : 'Open the recipe site in the selected available browser tab.');
  if (base && action === 'repeat') {
    const fields = base.steps.filter(s => s.verb === 'type');
    const rows = preflightSheet(fields, options.sheet, deps?.bindings);
    const batchId = randomUUID();
    const receipts: { runId: string; row: number; revision: number; completed: number; status: string }[] = [];
    for (const [index, row] of rows.entries()) {
      const receipt = { runId: `${batchId}:${index + 1}`, row: index + 1, revision: base.revision, completed: 0, status: 'failed' };
      try {
        await executeRecipeRow(base.steps, origin, row, send, () => { receipt.completed++; }, `row ${index + 1}`, options.companionTab, {
          runId: receipt.runId,
          actorId: `recipe:${name}`,
        });
        receipt.status = 'ok';
      } finally {
        // Never persist cell values. A failed row is recorded and later rows are not attempted.
        if (options.sheet) appendFileSync(join(dir, name + '.runs.jsonl'), JSON.stringify(receipt) + '\n', { mode: 0o600 });
        receipts.push(receipt);
        if (options.sheet) debug.log('browser.demo', 'sheet-row', receipt);
      }
    }
    return { revision: base.revision, completed: base.steps.length, ...(options.sheet ? { batchId, receipts } : {}) };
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
  const body: Revision = { captureManifest: end.captureManifest, schema: 'recipe@1', kind: 'web', name, source: 'person', origin, revision: history.length + 1, steps };
  if (base && action === 'correct') {
    // Without a step hint, compare the person's complete trace with the signed revision.
    if (options.step === undefined) {
      check(steps.length === base.steps.length, 'Demonstrate the whole recipe with one changed target, or supply --step.');
      const changed = steps.flatMap((step, i) =>
        step.verb !== base.steps[i]!.verb || step.target !== base.steps[i]!.target ? [i] : []);
      check(changed.length === 1, 'Expected exactly one correction. No revision was saved.');
      index = changed[0]!;
      before = base.steps[index];
    }
    check(before, 'Choose a valid step to correct.');
    const after = options.step === undefined ? steps[index]! : steps[0]!;
    check((options.step === undefined || steps.length === 1) && before.verb === after.verb && before.target !== after.target, 'Demonstrate one changed target of the same kind.');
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
    debug.log('browser.demo', 'revision-saved', { revision: body.revision, correctedStep: body.diff?.step });
  } finally {
    release();
    rmSync(tmp, { force: true });
  }
  return { ...body, ...(body.diff ? {
    card: { kind: 'recipe-correction', title: `Recipe r${body.revision}`, fromRevision: base!.revision,
      revision: body.revision, diff: body.diff, previousSignature: history.at(-1)!.sig, signature: sign(body) },
  } : {}) };

}
