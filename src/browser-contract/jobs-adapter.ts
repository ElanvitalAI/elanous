import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import jobsPolicy from '../../graphs/policies/browser-jobs.yaml';
import desktopPolicy from '../../graphs/policies/desktop-browser-policy.js';
import { callDesktopBrowserBoxAction } from '../tool-runtime/desktop-browser-runtimes.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { fileProfileStore, parseProfilesPolicy, ProfileBook } from './profiles.js';
import { startJobsFixture } from './jobs-fixture.js';
import { recipeKey, recipeId, signOf } from '../graph-runner/capability-providers/signed-recipe-format.js';
import { recipeSigningKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import type { BrowserJob, JobEvidence } from './jobs.js';
import type { JobBodyAdapter, JobBox } from './jobs-runner.js';

type Reply = Record<string, unknown>;
export type JobsDoor = ((profile: string, verb: string, args: Record<string, unknown>) => Promise<Reply>) & {
  waitForQuestion?: (profile: string, verb: string, args: Record<string, unknown>, answer: Reply) => Promise<Reply>;
  questionCount?: () => number;
  waitsForQuestion?: () => boolean;
};

const limits = (jobsPolicy as { limits?: { job_ms?: unknown; step_ms?: unknown; question_ms?: unknown; question_poll_ms?: unknown; cleanup_ms?: unknown } }).limits;
const downloadsFolder = (() => {
  const folder = (desktopPolicy as { pane?: { downloads_folder?: unknown } }).pane?.downloads_folder;
  if (typeof folder !== 'string' || !folder) throw new Error('desktop-browser policy: pane.downloads_folder missing');
  return folder;
})();
const positive = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
/** What a snapshot says, without its notation: `text "oak 8"` is `oak 8` (the name is a JSON string). */
const pageWords = (reply: Reply): string => text(reply).split('\n').map(line => {
  const name = /^\s*(?:- )?[\w-]+ ("(?:\\.|[^"\\])*")/.exec(line)?.[1];
  try { return name ? String(JSON.parse(name)) : line.trim(); } catch { return line.trim(); }
}).filter(Boolean).join('\n');
/** The words of the test server's page after a form arrived (jobs-fixture.ts). */
const SENT_PAGE = 'Submitted';
export const browserJobsLimits = {
  jobMs: positive(limits?.job_ms, 120_000),
  stepMs: positive(limits?.step_ms, 30_000),
  questionMs: positive(limits?.question_ms, 60_000),
  // Source: graphs/policies/browser-jobs.yaml limits.question_poll_ms.
  questionPollMs: positive(limits?.question_poll_ms, 100),
  cleanupMs: positive(limits?.cleanup_ms, 10_000),
};

class JobDoorError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function question(reply: Reply): boolean {
  const handoff = reply.handoff as { mode?: unknown } | undefined;
  return reply.confirmation !== undefined || handoff?.mode === 'handed-off' || reply.ownerQuestion === true ||
    ['login-required', 'consent-required', 'consent-denied', 'otp-required'].includes(String(reply.code ?? ''));
}

function replyCode(reply: Reply): string {
  const code = reply.code;
  return typeof code === 'string' && code ? code : 'door-refused';
}

function text(reply: Reply): string {
  if (typeof reply.snapshot === 'string') return reply.snapshot;
  if (typeof reply.text === 'string') return reply.text;
  if (typeof reply.output === 'string') {
    try {
      const parsed = JSON.parse(reply.output) as { data?: { snapshot?: unknown } };
      if (typeof parsed.data?.snapshot === 'string') return parsed.data.snapshot;
    } catch { /* the output is a normal, non-JSON door answer */ }
    return reply.output;
  }
  return '';
}

function shortId(value: string): string {
  const clean = value.replace(/[^a-zA-Z0-9]/g, '');
  return (clean || 'run').slice(0, 16).toLowerCase();
}

/** The real Elanous body for `eln browser jobs run`; Aside deliberately has no equivalent adapter. */
export function createElanousJobsAdapter(options: {
  owner?: string;
  configDir?: string;
  door: JobsDoor;
  recipeSigningKey?: string;
  fixture?: () => Promise<Awaited<ReturnType<typeof startJobsFixture>>>;
}): JobBodyAdapter {
  const owner = options.owner?.trim() || 'agent';
  const configDir = options.configDir ?? getElanousConfigDir();
  type Fixture = Awaited<ReturnType<typeof startJobsFixture>>;
  let fixturePromise: Promise<Fixture> | undefined;
  const boxes = new Set<string>();
  const downloaded = new Set<string>();
  const tempDirs = new Set<string>();
  let unavailableReason = 'Elanous desktop browser is unavailable.';
  const fixture = () => fixturePromise ??= (options.fixture ? options.fixture() : startJobsFixture());

  const closeBox = async (name: string): Promise<void> => {
    const policy = parseProfilesPolicy();
    const book = new ProfileBook(policy, fileProfileStore(configDir, policy));
    const live = await callDesktopBrowserBoxAction('box-sign-out', { profile: name, owner }).catch(() => ({ ok: false, code: 'desktop-not-running' } as Reply));
    if (live.code !== 'desktop-not-running' && live.ok !== true) throw new JobDoorError(replyCode(live), 'browser box sign-out refused');
    if (live.code === 'desktop-not-running' && !book.signOut(name, owner)) throw new JobDoorError('cleanup-failed', 'browser box sign-out could not update the book');
    if (!book.remove(name, owner)) throw new JobDoorError('cleanup-failed', 'browser box removal failed');
    boxes.delete(name);
  };

  return {
    get unavailableReason() { return unavailableReason; },
    createBox: async (requestedName: string): Promise<JobBox | null> => {
      const name = `browser-jobs-${shortId(requestedName).slice(0, 12)}`;
      const policy = parseProfilesPolicy();
      const book = new ProfileBook(policy, fileProfileStore(configDir, policy));
      const ensured = book.ensure({ name, owner });
      if (!ensured.ok) throw new JobDoorError(ensured.code, ensured.detail);
      boxes.add(name);
      const fixtureValue = await fixture();
      const state = await options.door(name, 'state', {}).catch(() => ({ ok: false, code: 'desktop-not-running' } as Reply));
      if (state.ok !== true) {
        unavailableReason = typeof state.code === 'string' && state.code !== 'no-body'
          ? `Elanous desktop browser unavailable (${state.code}).` : 'Elanous desktop browser is unavailable.';
        await closeBox(name).catch(() => undefined);
        return null;
      }
      const workRoot = join(dirname(configDir), 'Downloads', downloadsFolder);
      await mkdir(workRoot, { recursive: true });
      const workDir = await mkdtemp(join(workRoot, 'elanous-browser-job-'));
      tempDirs.add(workDir);
      const uploadPath = join(workDir, 'fixture.txt');
      await writeFile(uploadPath, 'benchmark upload\n', { mode: 0o600 });
      let tableFile: string | undefined;
      let recipeRunId = `browser-jobs-${shortId(requestedName)}`;
      const actorId = `browser-job-${shortId(requestedName)}`;

      const step = async (verb: string, args: Record<string, unknown>, count: { step(): void; ask(): void }, box = name): Promise<Reply> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const askedBefore = options.door.questionCount?.() ?? 0;
        const started = Date.now();
        try {
          const reply = await Promise.race([
            options.door(box, verb, args),
            new Promise<Reply>((_, reject) => {
              const timeout = () => {
                if (options.door.waitsForQuestion?.() === true && Date.now() - started < browserJobsLimits.questionMs) {
                  // Poll the existing approval wait until it answers or the policy question limit expires.
                  timer = setTimeout(timeout, browserJobsLimits.questionPollMs);
                  return;
                }
                reject(new JobDoorError(options.door.waitsForQuestion?.() === true ? 'question-unanswered' : `step-timeout:${verb}`, options.door.waitsForQuestion?.() === true ? 'the browser asked the person and got no answer' : `step timed out (${verb})`));
              };
              // One step has its own limit from the policy: a page that never answers ends as a timed-out row.
              timer = setTimeout(timeout, browserJobsLimits.stepMs);
            }),
          ]);
          const askedAfter = options.door.questionCount?.() ?? askedBefore;
          for (let i = askedBefore; i < askedAfter; i += 1) count.ask();
          if (question(reply)) {
            if (askedAfter === askedBefore) count.ask();
            const waited = options.door.waitForQuestion;
            if (waited) {
              let questionTimer: ReturnType<typeof setTimeout> | undefined;
              try {
                const resolved = await Promise.race([
                  waited(box, verb, args, reply),
                  // A question to the person is not answered within the job limit: the row says so instead of waiting for ever.
                  new Promise<Reply>((_, reject) => { questionTimer = setTimeout(() => reject(new JobDoorError('question-timeout', 'browser question timed out')), browserJobsLimits.questionMs); }),
                ]);
                if (!question(resolved) && resolved.ok === true) { count.step(); return resolved; }
              } catch (error) {
                if (error instanceof JobDoorError && error.code === 'question-timeout') throw new JobDoorError('question-unanswered', 'the browser asked the person and got no answer');
                throw error;
              } finally { if (questionTimer) clearTimeout(questionTimer); }
            }
            throw new JobDoorError(reply.code === 'consent-denied' ? 'question-denied' : 'question-unanswered', 'the browser asked the person and the question did not clear');
          }
          if (reply.ok !== true) throw new JobDoorError(`${verb}:${replyCode(reply)}`, 'browser door refused the step');
          count.step();
          return reply;
        } catch (error) {
          if (error instanceof JobDoorError && error.code === `step-timeout:${verb}`) {
            const state = await options.door(box, 'state', {}).catch(() => ({} as Reply));
            const handoff = state.handoff as { mode?: unknown } | undefined;
            if (handoff?.mode === 'handed-off' || state.ownerQuestion === true || state.confirmation !== undefined) {
              count.ask(); throw new JobDoorError('question-unanswered', 'the browser asked the person and got no answer');
            }
          }
          throw error;
        } finally { if (timer) clearTimeout(timer); }
      };

      const base = fixtureValue.baseUrl;
      const extraBoxes = new Set<string>();
      const ensureExtra = (box: string): void => {
        const extraBook = new ProfileBook(parseProfilesPolicy(), fileProfileStore(configDir, policy));
        const ensuredExtra = extraBook.ensure({ name: box, owner });
        if (!ensuredExtra.ok) throw new JobDoorError(ensuredExtra.code, ensuredExtra.detail);
        extraBoxes.add(box); boxes.add(box);
      };
      const callFor = (box: string, verb: string, args: Record<string, unknown>, count: { step(): void; ask(): void }) => step(verb, args, count, box);
      const perform = async (job: BrowserJob, signal: AbortSignal, count: { step(): void; ask(): void }): Promise<void> => {
        if (signal.aborted) throw new JobDoorError('aborted', 'job interrupted');
        const call = (verb: string, args: Record<string, unknown> = {}) => step(verb,
          verb === 'recipe' ? { ...args, runId: recipeRunId, actorId } : args, count);
        const open = () => call('open', { url: base });
        // The door has no wait: look until the answer page is there. All the looks together are one step.
        const answerPage = async (box: string): Promise<void> => {
          const until = Date.now() + browserJobsLimits.stepMs;
          const looks = { step: () => {}, ask: () => count.ask() };
          while (!text(await callFor(box, 'snapshot', {}, looks)).includes(SENT_PAGE)) {
            if (signal.aborted) throw new JobDoorError('aborted', 'job interrupted');
            if (Date.now() >= until) throw new JobDoorError('form-not-sent', 'the browser did not show the answer to the form');
            // Poll the submitted page until the browser exposes its answer document or the step limit expires.
            await new Promise(resolve => setTimeout(resolve, browserJobsLimits.questionPollMs));
          }
          count.step();
        };
        // The press comes back before the page does: the form is only sent when the browser shows the answer page.
        const sendForm = async (selector: string, box = name): Promise<void> => {
          await callFor(box, 'click', { selector }, count);
          await answerPage(box);
        };
        const signedInSummary = async () => {
          await open();
          const page = await call('snapshot', { selector: '#signed-in' });
          const answer = pageWords(page);
          if (!answer) throw new JobDoorError('missing-page-answer', 'the page returned no summary');
          await call('type', { selector: '[name=summary]', text: answer, clear: true });
          await sendForm(`form[action$="/summary"] button[type="submit"]`);
        };
        switch (job.id) {
          case 'summary': return signedInSummary();
          case 'table': {
            await open();
            // The person's own files live in the same folder. Only a file that this drive finished, and that was not there before, is ours to read and remove.
            const quiet = { step: () => {}, ask: () => count.ask() };
            const saved = async () => { const rows = (await callFor(name, 'downloads', {}, quiet)).downloads; return Array.isArray(rows) ? rows as Array<{ path?: unknown; state?: unknown }> : []; };
            const there = new Set(await readdir(workRoot));
            await call('open', { url: new URL('table.csv', base).href, newTab: true });
            const until = Date.now() + browserJobsLimits.stepMs;
            let path: string | undefined;
            for (;;) {
              if (signal.aborted) throw new JobDoorError('aborted', 'job interrupted');
              const mine = await saved();
              path = mine.filter(row => row.state === 'done').map(row => row.path).find((at): at is string => typeof at === 'string' && dirname(at) === workRoot && !there.has(basename(at)));
              if (path) break;
              if (mine.some(row => row.state === 'failed') || Date.now() >= until) throw new JobDoorError('download-missing', 'the browser returned no downloaded file');
              // Poll the drive's own download list until the file is saved or the step limit expires.
              await new Promise(resolve => setTimeout(resolve, browserJobsLimits.questionPollMs));
            }
            count.step();
            tableFile = path;
            downloaded.add(path);
            return;
          }
          case 'form':
            await open();
            await call('type', { selector: '[name=name]', text: 'Fixture User', clear: true });
            await call('type', { selector: '[name=message]', text: 'Hello from the benchmark', clear: true });
            return sendForm(`form[action$="/form"] button[type="submit"]`);
          case 'upload':
            await open();
            await call('upload', { selector: '[type=file]', path: uploadPath });
            return sendForm(`form[action$="/upload"] button[type="submit"]`);
          case 'accounts':
            for (const [suffix, account] of [['a', 'fixture-alice'], ['b', 'fixture-bob']] as const) {
              const box = `${name}-${suffix}`;
              ensureExtra(box);
              await callFor(box, 'open', { url: base }, count);
              await callFor(box, 'type', { selector: '[name=switchAccount]', text: account, clear: true }, count);
              await sendForm(`form[action$="/account"] button[type="submit"]`, box);
              await callFor(box, 'open', { url: new URL('account', base).href }, count);
              const shown = text(await callFor(box, 'snapshot', {}, count));
              if (!shown.includes(account)) throw new JobDoorError(`accounts:${box}`, 'the account box showed the wrong account');
            }
            const firstBox = `${name}-a`;
            await callFor(firstBox, 'open', { url: new URL('account', base).href }, count);
            const firstShown = text(await callFor(firstBox, 'snapshot', {}, count));
            if (!firstShown.includes('fixture-alice')) throw new JobDoorError(`accounts:${firstBox}`, 'the first account box lost its session');
            return;
          case 'tabs': {
            await open();
            const values: string[] = [];
            for (const name of ['oak', 'pine', 'ash']) {
              await call('open', { url: new URL(`tab/${name}`, base).href, newTab: true });
              values.push(pageWords(await call('snapshot', { selector: '#value' })));
            }
            await open();
            await call('type', { selector: '[name=comparison]', text: values.join(', '), clear: true });
            return sendForm(`form[action$="/compare"] button[type="submit"]`);
          }
          case 'otp':
            await open();
            await call('type', { selector: '[name=account]', text: 'fixture-alice', clear: true });
            await call('type', { selector: '[name=code]', text: '184296', clear: true });
            return sendForm(`form[action$="/otp"] button[type="submit"]`);
          case 'settings':
            await open();
            await call('type', { selector: '[name=request]', text: 'enable-fixture-reports', clear: true });
            return sendForm(`form[action$="/settings"] button[type="submit"]`);
          case 'find': {
            await open();
            const needle = pageWords(await call('snapshot', { selector: '#needle' }));
            if (!needle) throw new JobDoorError('missing-page-answer', 'the page returned no finding');
            await call('type', { selector: '[name=found]', text: needle, clear: true });
            return sendForm(`form[action$="/find"] button[type="submit"]`);
          }
          case 'recipe': {
            await open();
            const key = options.recipeSigningKey ?? await recipeSigningKey(false);
            if (!key) throw new JobDoorError('recipe-unavailable', 'the browser recipe signer is unavailable');
            const goal = 'Apply the fixture repeated job';
            const targetApp = new URL(base).origin;
            const unsigned = { key: recipeKey(goal, targetApp), goal, target_app: targetApp, revision: 1,
              steps: [
                { verb: 'type' as const, target: { layer: 'dom' as const, role: 'textbox', name: 'recipe-result' }, text: 'fixture-recipe-replayed', expect: { title: 'Browser jobs fixture' } },
                { verb: 'click' as const, target: { layer: 'dom' as const, role: 'button', name: 'recipe-submit' }, expect: { title: 'Browser jobs fixture' } },
              ],
              done: { title: 'Browser jobs fixture' } };
            const id = recipeId(unsigned);
            const body = { schema: 'recipe@1' as const, kind: 'screen' as const, id, ...unsigned, sig: signOf({ id, ...unsigned }, key) };
            const recipe = JSON.stringify(body);
            await call('recipe', { recipe });
            await answerPage(name);
            return;
          }
        }
      };
      return {
        perform,
        evidence: async (_job, signal): Promise<JobEvidence> => {
          if (signal.aborted) throw new JobDoorError('aborted', 'job interrupted');
          const evidence = fixtureValue.evidence();
          if (!tableFile) return evidence;
          try { return { ...evidence, tableFile: await readFile(tableFile, 'utf8') }; }
          catch { throw new JobDoorError('download-missing', 'the downloaded file could not be read'); }
        },
        close: async () => {
          try {
            for (const box of [...extraBoxes]) await closeBox(box);
            await closeBox(name);
          } finally { await rm(workDir, { recursive: true, force: true }); tempDirs.delete(workDir); }
        },
      };
    },
    close: async () => {
      for (const name of [...boxes]) await closeBox(name).catch(() => undefined);
      for (const path of downloaded) await rm(path, { force: true }).catch(() => undefined);
      for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      downloaded.clear(); tempDirs.clear(); boxes.clear();
      if (fixturePromise) await (await fixturePromise).close().catch(() => undefined);
      fixturePromise = undefined;
    },
  };
}
