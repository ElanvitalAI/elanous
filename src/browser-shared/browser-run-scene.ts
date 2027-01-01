import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordRecipeStep, type Recipe, type RecipeStep } from '../decide/recipe.js';

export const browserSceneSchema = 'simkit/browser-run@1';

export type BrowserSceneRead = {
  status: 'ok' | 'failed' | 'timeout' | 'empty' | 'broken' | 'unknown';
  answer?: string;
  line?: 'ok' | 'broken';
};

export type BrowserSceneFrame = {
  handle: string;
  secretVisible?: boolean;
  customerNameVisible?: boolean;
  hostLiteralVisible?: boolean;
};

export type BrowserSceneExecution = {
  session: 'preserved' | 'lost';
  recording: 'backed-up' | 'failed';
  read: BrowserSceneRead;
  frames: readonly BrowserSceneFrame[];
};

export type BrowserSceneRunInput = {
  runId: string;
  receiptDir: string;
  hosts: readonly string[];
  probeHost: (host: string, signal: AbortSignal) => Promise<boolean>;
  execute: (host: string, signal: AbortSignal) => Promise<BrowserSceneExecution>;
  mode: 'real' | 'shadow';
  installedBuildSignatureVerified: boolean;
  hostTimeoutMs?: number;
};

export type BrowserSceneRunResult = {
  ok: boolean;
  reason?: string;
  receiptCount: 0 | 1;
  secretFrames: number;
  selectedHostIndex?: number;
  hostFailures: number;
  ran: boolean;
};

function validRunId(runId: string) {
  return /^[A-Za-z0-9._-]+$/.test(runId);
}

function receiptPath(input: BrowserSceneRunInput) {
  return join(input.receiptDir, `${input.runId}.receipt.json`);
}

function lockPath(input: BrowserSceneRunInput) {
  return join(input.receiptDir, `${input.runId}.lock`);
}

async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      // Bound host work and abort it when the deadline expires.
      new Promise<undefined>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(undefined); }, timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function existingReceipt(input: BrowserSceneRunInput): BrowserSceneRunResult | undefined {
  const path = receiptPath(input);
  if (!existsSync(path)) return undefined;
  try {
    const receipt = JSON.parse(readFileSync(path, 'utf8')) as { secretFrames?: unknown; hostIndex?: unknown };
    if (receipt.secretFrames !== 0 || typeof receipt.hostIndex !== 'number' || !Number.isInteger(receipt.hostIndex)) return undefined;
    return { ok: true, receiptCount: 1, secretFrames: 0, selectedHostIndex: receipt.hostIndex, hostFailures: 0, ran: false };
  } catch {
    return undefined;
  }
}

function busyResult(input: BrowserSceneRunInput, timeoutMs: number): Promise<BrowserSceneRunResult> {
  const deadline = Date.now() + timeoutMs;
  return new Promise(resolve => {
    const poll = () => {
      const receipt = existingReceipt(input);
      if (receipt) return resolve(receipt);
      if (Date.now() >= deadline) return resolve({ ok: false, reason: 'run already in progress', receiptCount: 0, secretFrames: 0, hostFailures: 0, ran: false });
      // Give the lock owner time to publish its receipt before checking again.
      setTimeout(poll, 5);
    };
    poll();
  });
}

/** Run the real browser door against an ordered host ledger and issue one redacted receipt. */
export async function runBrowserScene(input: BrowserSceneRunInput): Promise<BrowserSceneRunResult> {
  if (!validRunId(input.runId) || !input.hosts.length || input.mode !== 'real' || !input.installedBuildSignatureVerified) {
    return { ok: false, reason: 'invalid real-browser run', receiptCount: 0, secretFrames: 0, hostFailures: 0, ran: false };
  }
  mkdirSync(input.receiptDir, { recursive: true, mode: 0o700 });
  const prior = existingReceipt(input);
  if (prior) return prior;
  const timeoutMs = Math.max(10, Math.min(input.hostTimeoutMs ?? 1000, 30_000));
  const lock = lockPath(input);
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs > timeoutMs) {
        rmdirSync(lock);
        mkdirSync(lock, { mode: 0o700 });
      } else return busyResult(input, timeoutMs);
    } catch {
      return busyResult(input, timeoutMs);
    }
  }
  try {
    const afterLock = existingReceipt(input);
    if (afterLock) return afterLock;
    let hostFailures = 0;
    let selectedHostIndex: number | undefined;
    for (let index = 0; index < input.hosts.length; index++) {
      const available = await withTimeout(signal => input.probeHost(input.hosts[index]!, signal), timeoutMs);
      if (available === true) {
        selectedHostIndex = index;
        break;
      }
      hostFailures++;
    }
    if (selectedHostIndex === undefined) return { ok: false, reason: 'no browser host available', receiptCount: 0, secretFrames: 0, hostFailures, ran: true };
    const execution = await withTimeout(signal => input.execute(input.hosts[selectedHostIndex!]!, signal), timeoutMs);
    if (!execution) return { ok: false, reason: 'browser run timeout', receiptCount: 0, secretFrames: 0, selectedHostIndex, hostFailures, ran: true };
    const secretFrames = execution.frames.filter(frame => frame.secretVisible === true || frame.customerNameVisible === true || frame.hostLiteralVisible === true).length;
    const readOk = execution.read.status === 'ok' && execution.read.answer?.trim() !== '' && execution.read.line === 'ok';
    if (execution.session !== 'preserved') return { ok: false, reason: 'session lost after restart', receiptCount: 0, secretFrames, selectedHostIndex, hostFailures, ran: true };
    if (execution.recording !== 'backed-up') return { ok: false, reason: 'recording backup failed', receiptCount: 0, secretFrames, selectedHostIndex, hostFailures, ran: true };
    if (!readOk) return { ok: false, reason: `browser read ${execution.read.status}`, receiptCount: 0, secretFrames, selectedHostIndex, hostFailures, ran: true };
    if (secretFrames !== 0) return { ok: false, reason: 'secret frame exposed', receiptCount: 0, secretFrames, selectedHostIndex, hostFailures, ran: true };
    const receipt = {
      schema: browserSceneSchema,
      runId: input.runId,
      mode: input.mode,
      installedBuildSignatureVerified: true,
      hostIndex: selectedHostIndex,
      hostFailures,
      frameHandles: execution.frames.map(frame => frame.handle),
      secretFrames: 0,
      receiptCount: 1,
    };
    try {
      writeFileSync(receiptPath(input), JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
    } catch {
      const raced = existingReceipt(input);
      if (raced) return raced;
      return { ok: false, reason: 'receipt write failed', receiptCount: 0, secretFrames: 0, selectedHostIndex, hostFailures, ran: true };
    }
    return { ok: true, receiptCount: 1, secretFrames: 0, selectedHostIndex, hostFailures, ran: true };
  } finally {
    try { rmdirSync(lock); } catch { /* another process recovered the stale lock */ }
  }
}

/** Keep the original plan separate from what the devices actually did. A missing
 * DOM control can turn a planned click into a screen action at the same index. */
export function saveBrowserScene(dir: string, plan: RecipeStep[], evidence?: Readonly<Record<string, unknown>>) {
  try {
    if (!plan.length || !Array.isArray(evidence?.steps) || evidence.steps.length !== plan.length ||
        !Array.isArray(evidence.events)) throw new Error('Incomplete browser run');
    const scene = {
      schema: browserSceneSchema,
      plan: plan.map(recordRecipeStep),
      expected: evidence.steps.map(recordRecipeStep),
      missing: evidence.events.filter(event => event.type === 'dom-missing').map(event => event.index),
    };
    const path = join(dir, `${randomUUID()}.simkit.json`);
    writeFileSync(path, JSON.stringify(scene), { flag: 'wx', mode: 0o600 });
    return { path };
  } catch {
    // The actions already happened. Never turn a write error into a retry of the recipe.
    return { error: 'Could not save the regression scene. Check the run ledger.' };
  }
}

/** Record a replayable recipe from observed run steps (layer + data-el targets), omitting private metadata. */
export function saveRecordedRecipe(dir: string, recipe: Recipe, evidence?: Readonly<Record<string, unknown>>): { path?: string; error?: string } {
  try {
    if (!Array.isArray(evidence?.steps) || !evidence.steps.length) throw new Error('Incomplete browser run');
    const recorded: Recipe = {
      name: recipe.name,
      description: '',
      requiredStateKeys: recipe.requiredStateKeys,
      questions: recipe.questions,
      ...(recipe.gate ? { gate: recipe.gate } : {}),
      steps: evidence.steps.map(recordRecipeStep),
    };
    const path = join(dir, `${randomUUID()}.recipe.json`);
    writeFileSync(path, JSON.stringify(recorded), { flag: 'wx', mode: 0o600 });
    return { path };
  } catch {
    return { error: 'Could not save the recorded recipe. Check the run ledger.' };
  }
}
