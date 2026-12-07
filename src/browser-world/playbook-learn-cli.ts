import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parse, stringify } from 'yaml';
import { liveBrowserBrains, runBrowserModelStep } from '../nexus/worker-registry/browser-router-step.js';
import { createPlaybookReplayActor } from '../ux-sim/sim-world/browser-world/playbook-coevolve.js';
import { liveBrowserPlaybooks, playbookSite } from './live-playbooks.js';
import type { SitePlaybook } from './playbook-coevolve.js';
import { browserRunContext, StepLedger } from './receipts.js';

export async function learnBrowserPlaybook(configDir: string, actorId: string, runId: string, url: string): Promise<boolean> {
  const site = playbookSite(url);
  if (!site || !browserRunContext({ actorId, runId })) throw new Error('Supply a browser actor ID, run ID, and an HTTP or HTTPS page URL.');
  const { policy, service, publish } = liveBrowserPlaybooks(configDir);
  const replay = createPlaybookReplayActor(site);
  if (!replay) {
    const reason = 'This site has no registered SimKit replay actor.';
    publish({ type: 'browser.playbook.autopsy', actorId, runId, site, stage: 'verify', reason });
    throw new Error(reason);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Playbook learning requires a terminal for person review.');

  const result = await service.learn({ actorId, runId, site }, {
    publish,
    replay: replay.send,
    async distill(prompt, trajectory) {
      const action = 'read-snapshot';
      const snapshot = JSON.stringify(trajectory);
      if (snapshot.length > policy.context.pageMaxChars) throw new Error('The trajectory exceeds the browser model input limit.');
      const result = await runBrowserModelStep({
        action, goal: '', ledger: new StepLedger(configDir, policy), brains: liveBrowserBrains,
        policy: {
          ...policy,
          browserModelRoles: { ...policy.browserModelRoles, [action]: { ...policy.browserModelRoles[action], instruction: prompt } },
        },
        snapshot: async () => ({ ok: true, snapshot }),
      });
      if (result.ok !== true || typeof result.output !== 'string') throw new Error('The browser model could not distill the playbook.');
      return result.output;
    },
    async review(_actor, candidate) {
      process.stdout.write(stringify(candidate));
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await terminal.question('Type approve, decline, or the path to the edited YAML to approve that revision: ')).trim();
        if (answer === 'approve') return candidate;
        if (answer === 'decline' || !answer) return null;
        return parse(await readFile(answer, 'utf8'), { maxAliasCount: 0 }) as SitePlaybook;
      } finally {
        terminal.close();
      }
    },
  });
  console.log(result.promoted ? 'Promoted a replay-verified playbook.' : 'The run did not promote a playbook. See the browser actor events for the reason.');
  return result.promoted;
}
