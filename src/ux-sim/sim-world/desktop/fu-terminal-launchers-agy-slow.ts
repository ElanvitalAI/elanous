// FU-TERMINAL-LAUNCHERS-AGY-SLOW — the real CellShell with a remembered Antigravity terminal next to a shell. Only the
// daemon's answer (slow, none, «not installed», the path) and the terminal's drawing are synthetic.
import { cellLayoutPolicy, defaultCellState, openCell, saveCellState } from '../../../../apps/pwa/src/lib/cell-layout.js';
import { terminalLaunchers } from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

// FU-TERMINAL-LAUNCHERS-AGY-SLOW — a slow agy check explains its wait while other launchers remain usable.
// This scene enters through the shipped launcher status/start-line helpers and fakes only the executable answer in the
// isolated universe. Each contract line is an independent literal check; no expected value is copied from product output.
import { join } from 'node:path';
import {
  AGY_LAUNCHER_CHECK_FAILED_MESSAGE,
  AGY_LAUNCHER_CHECKING_MESSAGE,
  isAgyLauncherPending,
} from '../../../maturity/desktop-terminal-launchers.js';
import {
  launcherStartLine,
  unknownLauncherStatuses,
} from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';


type Check = { readonly name: string; readonly ok: boolean; readonly observed: unknown };

const helperScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-TERMINAL-LAUNCHERS-AGY-SLOW',
  title: 'A slow agy launcher check explains the wait and leaves other launchers usable',
  async run(ctx) {
    const policy = terminalLaunchers();
    const waiting = unknownLauncherStatuses(policy);
    const agyWaiting = waiting.find((launcher) => launcher.id === 'agy');
    const fakeAgyPath = join(ctx.universeRoot, 'fake-bin', 'agy');

    const checks: Check[] = [
      {
        name: 'C1: agy is explicitly pending, not blank',
        ok: isAgyLauncherPending(agyWaiting) && AGY_LAUNCHER_CHECKING_MESSAGE === 'Checking Antigravity before opening the terminal…',
        observed: { pending: isAgyLauncherPending(agyWaiting), message: AGY_LAUNCHER_CHECKING_MESSAGE },
      },
      {
        name: 'C2: other launcher answers are usable while agy is pending',
        ok: launcherStartLine(policy, 'codex', waiting) === 'codex\r' && launcherStartLine(policy, 'claude', waiting) === 'claude\r',
        observed: { codex: launcherStartLine(policy, 'codex', waiting), claude: launcherStartLine(policy, 'claude', waiting) },
      },
      {
        name: 'E1: an unanswered check offers retry instead of success',
        ok: AGY_LAUNCHER_CHECK_FAILED_MESSAGE === 'Could not check Antigravity. Try again.',
        observed: AGY_LAUNCHER_CHECK_FAILED_MESSAGE,
      },
    ];
    for (const check of checks) ctx.recorder.event('desktop.terminal-launchers.check', check);
    const firstFailure = checks.find((check) => !check.ok);
    if (firstFailure) return { ok: false, diff: `${firstFailure.name}: ${JSON.stringify(firstFailure.observed)}`, reason: firstFailure.name };

    // The delayed confirmation is a fake outside answer stored under this run's isolated universe.
    const answered = waiting.map((launcher) => launcher.id === 'agy'
      ? { ...launcher, installed: true, resolvedPath: fakeAgyPath }
      : launcher);
    const agyAnswered = answered.find((launcher) => launcher.id === 'agy');
    const answerCheck: Check = {
      name: 'C1: agy opens when its resolved path arrives',
      ok: !isAgyLauncherPending(agyAnswered) && launcherStartLine(policy, 'agy', answered) === `'${fakeAgyPath}'\r`,
      observed: { pending: isAgyLauncherPending(agyAnswered), startLine: launcherStartLine(policy, 'agy', answered) },
    };
    ctx.recorder.event('desktop.terminal-launchers.answer', answerCheck);
    if (!answerCheck.ok) return { ok: false, diff: `${answerCheck.name}: ${JSON.stringify(answerCheck.observed)}`, reason: answerCheck.name };

    // Shell is not part of the launcher probe: its empty start line remains immediately available.
    const shellCheck: Check = {
      name: 'E2: Shell remains available regardless of agy',
      ok: launcherStartLine(policy, 'shell', waiting) === null,
      observed: launcherStartLine(policy, 'shell', waiting),
    };
    ctx.recorder.event('desktop.terminal-launchers.shell', shellCheck);
    if (!shellCheck.ok) return { ok: false, diff: `${shellCheck.name}: ${JSON.stringify(shellCheck.observed)}`, reason: shellCheck.name };
    return { ok: true };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-TERMINAL-LAUNCHERS-AGY-SLOW',
  title: 'A slow or missing answer about Antigravity is said in its place, and «not installed» is an answer',
  async run(ctx) {
    const helperResult = await helperScenarios[0]!.run(ctx);
    if (!helperResult.ok) return helperResult;
    const policy = cellLayoutPolicy();
    let state = defaultCellState(policy, () => `chat-${ctx.seed}`);
    for (const launcher of ['codex', 'agy']) state = openCell(state, { id: `cell-${launcher}`, kind: 'terminal', terminalId: `split-${launcher}`, launcher }, policy);
    const remembered: Record<string, string> = {};
    saveCellState({ getItem: () => null, setItem: (key: string, value: string) => { remembered[key] = value; }, removeItem: () => {} } as never, policy, null, state);
    const rows = (agy: Record<string, unknown>) => ({ launchers: terminalLaunchers().launchers.map((row) => row.id === 'agy' ? { ...row, ...agy } : { ...row, installed: true }) });
    const wrong: string[] = [];
    const check = (name: string, ok: boolean, seen: unknown) => {
      ctx.recorder.event('desktop.terminal-launchers.check', { name, ok, seen });
      if (!ok) wrong.push(`${name}: ${JSON.stringify(seen)}`);
    };
    let asked = 0;
    const answers: ReturnType<typeof Promise.withResolvers<unknown>>[] = [];
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', (path) => {
      if (!path.endsWith('/terminal-launchers')) return {};
      asked += 1;
      answers.push(Promise.withResolvers<unknown>());
      return answers.at(-1)!.promise;
    }, {
      desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions',
      Terminal: ({ terminalId, startLine }: { terminalId: string; startLine?: string }) => `[${terminalId} ${JSON.stringify(startLine ?? '')}]`,
    }, { sessionId: `agy-${ctx.seed}`, url: 'http://device/app/chat/', localStorage: remembered });
    try {
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
      await page.settle();
      const text = () => page.doc.body.textContent ?? '';
      const note = () => page.doc.querySelector('[data-el="terminal.agy.check"]');
      const answer = async (body: unknown) => {
        await page.act(() => { if (body instanceof Error) answers.at(-1)!.reject(body); else answers.at(-1)!.resolve(body); });
        await page.settle();
      };
      const retry = async () => { await page.act(() => { note()?.querySelector('button')?.click(); }); await page.settle(); };

      check('while the answer is on its way its place says so', note()?.textContent === 'Checking Antigravity…' && !text().includes('[split-agy'), text());
      check('the other terminal does not wait', text().includes('[split-codex "codex\\r"]'), text());

      await answer(new Error('no answer'));
      check('no answer: said, with one way to ask again', note()?.querySelector('[role="alert"]')?.textContent === 'Could not check Antigravity.' && note()?.querySelectorAll('button').length === 1, note()?.textContent);
      await retry();
      check('asking again asks the daemon again and waits', asked === 2 && note()?.textContent === 'Checking Antigravity…', { asked, note: note()?.textContent });
      await answer({ launchers: [] });
      check('an empty answer is no answer', note()?.querySelector('[role="alert"]') != null, note()?.textContent);

      await retry();
      await answer(rows({ installed: false, resolvedPath: null }));
      check('«not installed» is an answer: nothing says the check failed', note() === null && text().includes('[split-codex "codex\\r"]'), text());
    } finally { await page.close(); }

    const found = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell',
      (path) => path.endsWith('/terminal-launchers') ? rows({ installed: true, resolvedPath: '/fixture/agy' }) : {}, {
        desktopSpaces: true, children: 'Conversation', navigation: () => 'Sessions',
        Terminal: ({ terminalId, startLine }: { terminalId: string; startLine?: string }) => `[${terminalId} ${JSON.stringify(startLine ?? '')}]`,
      }, { sessionId: `agy-found-${ctx.seed}`, url: 'http://device/app/chat/', localStorage: remembered });
    try {
      await found.act(() => { found.window.dispatchEvent(new found.window.CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
      await found.settle();
      check('the path opens it', (found.doc.body.textContent ?? '').includes('[split-agy "\'/fixture/agy\'\\r"]'), found.doc.body.textContent);
    } finally { await found.close(); }
    return wrong.length ? { ok: false, reason: 'agy-launcher-check', diff: wrong.join('\n') } : { ok: true };
  },
}];
