// TERMINAL-TEAM — the real computer behind a team: a terminal tile in the person's window, the programs that are installed, the memory, the closing.
import { execFile } from 'node:child_process';
import { freemem } from 'node:os';
import { callDesktopBrowser } from '../tool-runtime/desktop-browser-runtimes.js';
import { spawnDesktopPane } from '../desktop-overview/live-panes.js';
import { HAND_POLICY, HELD_SAYS, shellPrompt } from '../terminal-hand/write-line.js';
import { forgetScreen, keepScreen } from './kept-screen.js';
import type { TeamAgent } from './start-line.js';
import type { TeamToolDeps } from './tool.js';
import { windowsScriptsHeldBack, windowsTeamShell } from './windows.js';

type Window = (request: { readonly verb: string; readonly feature: string; readonly args: Readonly<Record<string, unknown>> }) => Promise<unknown>;
interface Answer { readonly ok?: boolean; readonly code?: string; readonly message?: string; readonly output?: string }

/** Null = the window shows this terminal; else why not. A window that is slow to answer may have shown it all the same (seen 12-31: the
 *  team said «did not open», and the tile began a new program of its own), so silence is asked again and is never a «no». */
export async function shownInWindow(ask: Window, agent: TeamAgent, terminalId: string): Promise<string | null> {
  const say = (verb: string, args: Readonly<Record<string, unknown>>): Promise<Answer> => ask({ verb, feature: 'terminal', args }).then((answer) => answer as Answer, (error: unknown) => ({ ok: false, message: String(error) }));
  let answer = await say('open', { agent, terminalIds: [terminalId] });
  for (let turn = 0; answer.ok !== true && answer.code === 'timeout' && turn < 2; turn += 1) answer = await say('focus', { ids: [terminalId] }); // not-policy: each question has its own limit of twenty seconds
  if (answer.ok === true) return null;
  // Whatever the window does later, no tile without its terminal stays behind.
  if (answer.code === 'timeout') await say('close', { ids: [terminalId], confirm: true });
  return answer.message ?? answer.output ?? 'The window could not show the terminal.';
}

export const desktopTeam: TeamToolDeps = {
  ports: (cwd) => ({
    keep: keepScreen,
    async open(line, member) {
      const { findPreviewTerminalsById } = await import('../web-terminal/preview-tap-registry.js');
      const terminalId = await spawnDesktopPane({ cwd, command: '', ...(process.platform === 'win32' ? { shell: windowsTeamShell() } : {}) });
      const tile = findPreviewTerminalsById(terminalId)[0]?.pt;
      if (!tile) throw new Error('The terminal could not be opened.');
      // The person sees it before anything is typed. A window with no room says so, and the shell is closed again.
      const fault = await shownInWindow((request) => callDesktopBrowser('desktop_feature', request), member.agent, terminalId);
      if (fault) { tile.stop(); throw new Error(fault); }
      // The first line goes to the prompt of the shell, never into a question of its start files. That terminal stays for the person.
      const held = await shellPrompt(tile, HAND_POLICY.shell_start_ms);
      if (held) throw new Error(`Nothing was typed into it: ${HELD_SAYS[held]}. Its shell is not at its prompt; the person looks at the new terminal, answers there if it asks something, and then asks again.`);
      if (!tile.write(`${line}\r`)) throw new Error('The terminal took no letter.');
      return { terminalId, tile };
    },
  }),
  async missing(agents) {
    // The same questions as the «new terminal» menu asks.
    const { installedOnPath } = await import('../onboarding/subscription-sign-in.js');
    const { getCapturedEnv } = await import('../shell-env-bootstrap.js');
    const { launcherSignIn } = await import('../maturity/desktop-terminal-launchers.js');
    const { detectProviders } = await import('../llm/provider-detect.js');
    const signedIn: Readonly<Record<string, boolean | null>> = await detectProviders({ env: { ...process.env, ...(getCapturedEnv() as NodeJS.ProcessEnv) } }).then(launcherSignIn, () => ({}));
    const held = process.platform === 'win32' ? await windowsScriptsHeldBack() : null;
    return [...(held ? [held] : []), ...agents.flatMap((agent: TeamAgent) => (!installedOnPath(agent, getCapturedEnv() as NodeJS.ProcessEnv) ? [`${agent} is not installed on this computer`]
      : signedIn[agent] === false ? [`${agent} is not signed in; the person opens it once in a terminal and signs in there`] : []))];
  },
  async freeMemoryGb() {
    // macOS counts as «free» only what nobody has touched yet; what it can give back is in vm_stat.
    const bytes = process.platform !== 'darwin' ? freemem() : await new Promise<string>((resolve) => {
      execFile('/usr/bin/vm_stat', { encoding: 'utf8', timeout: 5_000 }, (error, out) => resolve(error ? '' : out)); // not-policy: no answer in this time = not known
    }).then(async (out) => (await import('../cli/doctor-readiness.js')).parseVmStatAvailableBytes(out));
    return bytes === null ? null : bytes / 2 ** 30;
  },
  show: (id) => callDesktopBrowser('desktop_feature', { verb: 'focus', feature: 'terminal', args: { ids: [id] } })
    .then((answer) => (answer as { ok?: boolean }).ok === true, () => false),
  stands: (id) => callDesktopBrowser('desktop_feature', { verb: 'state', feature: 'terminal', args: { ids: [id] } })
    .then((answer) => ((answer as { open?: readonly unknown[] }).open?.length ?? 0) > 0, () => false),
  async close(ids) {
    const { findPreviewTerminalsById, endPreviewTerminalForWebTap } = await import('../web-terminal/preview-tap-registry.js');
    const own = ids.flatMap((id) => findPreviewTerminalsById(id).filter(({ pt }) => pt.isAlive).map(({ pt }) => ({ id, pt })));
    for (const { pt } of own) pt.stop();
    const until = Date.now() + 3_000; // not-policy: a program that saves on its way out needs a moment
    while (own.some(({ pt }) => pt.isAlive) && Date.now() < until) await new Promise((resolve) => { setTimeout(resolve, 100); }); // wait-reason: the programs end
    for (const { pt } of own) if (!pt.isAlive) endPreviewTerminalForWebTap(pt, null);
    const gone = ids.filter((id) => !own.some((one) => one.id === id && one.pt.isAlive));
    for (const id of gone) forgetScreen(id);
    // Their tiles go too; the ones the person opened stay. A window that is closed already has none.
    if (gone.length) await callDesktopBrowser('desktop_feature', { verb: 'close', feature: 'terminal', args: { ids: gone, confirm: true } }).catch(() => null);
    return own.filter(({ pt }) => pt.isAlive).map(({ id }) => id);
  },
};
