// SIM-WORLD supervisors · UX-MAIL-377446 (LAND-GRAPH mail#377446 · #45580 review-must-fix).
// The review failed head 6241491acfa2 with four findings. The PR later merged at e1331dda05a9. This scene runs the
// shipped attach path (createWindowsHost.runKit) against a real kit log and counts polls, instead of matching the
// source text — a broken guard at first-run-win.ts fails these assertions.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { firstRunPolicy, type KitResult } from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

interface Finding { n: number; where: string }
interface Fixture { mail: number; pr: number; head: string; mergedHead: string; findings: Finding[] }
const fixture = (parse(readFileSync(new URL('../../worlds/packs/supervisors/UX-MAIL-377446.yaml', import.meta.url), 'utf8')) as { fixture: Fixture }).fixture;

const NOT_FINISHED = 'The Windows setup kit did not finish its checks after restarting.';

/** One attach run. `onPoll` runs once per follow sleep and may rewrite the log or stop the task. */
async function attach(log: string, onPoll?: (logPath: string, polls: { n: number; running: boolean }) => void): Promise<KitResult & { polls: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'ux-mail-377446-'));
  try {
    const policy = firstRunPolicy();
    const kitDir = join(dir, 'Elanous', 'setup-kit');
    mkdirSync(kitDir, { recursive: true });
    const logPath = join(kitDir, policy.windowsKit.logFile);
    writeFileSync(logPath, log);
    const polls = { n: 0, running: onPoll !== undefined };
    const host = createWindowsHost({
      policy, localAppData: dir,
      resumeRunning: async () => polls.running,
      ...(onPoll ? { sleep: async () => { polls.n += 1; onPoll(logPath, polls); } } : {}),
    });
    const result = await host.runKit({ mode: 'attach', onLine: () => {}, onProgress: () => {} });
    return { ...result, polls: polls.n };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-377446',
  title: 'PR #45580 review-must-fix: the attach path answers the findings at runtime',
  async run(ctx) {
    // Finding 2: a stopped resume whose own run never wrote a header is a failure, not the previous run's restart.
    const preHeader = await attach([
      '2026-12-03 23:28:00 Elanous lab setup - log: C:\\Users\\staff01\\AppData\\Local\\Elanous\\setup-kit\\setup.log',
      '2026-12-03 23:28:40 WSL is installed. Windows restarts in 60 seconds; setup continues by itself after you sign in.',
    ].join('\r\n'));
    // Finding 3: the ready line alone, with the task already stopped, is not success and needs no further poll.
    const readyOnly = await attach('Elanous lab setup\nelanous-ready 0.4.13\n');
    // Finding 4: a failure line written while the task still reports Running ends the follow on that same poll.
    const failedWhileRunning = await attach('Elanous lab setup\nelanous-ready 0.4.13\n', (logPath, polls) => {
      writeFileSync(logPath, 'Elanous lab setup\nelanous-ready 0.4.13\nElanous step failed\n');
      polls.running = false;
    });
    const answered = [
      preHeader.ok === false && preHeader.detail === NOT_FINISHED,
      readyOnly.ok === false && readyOnly.detail === NOT_FINISHED && readyOnly.polls === 0,
      failedWhileRunning.ok === false && failedWhileRunning.detail === 'Elanous step failed' && failedWhileRunning.polls === 1,
    ];
    const open = fixture.findings.filter((_f, i) => i > 0 && !answered[i - 1]).map((f) => f.n);
    ctx.recorder.event('ux.mail.review-must-fix', {
      mail: fixture.mail, pr: fixture.pr, head: fixture.head, mergedHead: fixture.mergedHead,
      polls: { preHeader: preHeader.polls, readyOnly: readyOnly.polls, failedWhileRunning: failedWhileRunning.polls },
      open,
    });
    if (open.length > 0) return { ok: false, diff: `mail#${fixture.mail} findings still open: ${open.join(',')}` };
    return { ok: true };
  },
}];
