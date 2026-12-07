// Done when one local workspace can research with a chosen Aside profile, verify a screen in an
// isolated ego lite task, and read the recovered failure back from the provider feedback ledger.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildBrowserDrivers,
  createBrowserLedger,
  parseBrowserWorkerPolicy,
  runBrowserTask,
  summarizeFriction,
  type DriverDeps,
} from '../../../nexus/worker-registry/browser-providers.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PROFILE = 'research-fixture';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-COEVOLVE-FEEDBACK',
  title: 'Aside research, ego lite visual verification, and browser feedback on one machine',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'browser-coevolve-feedback');
    mkdirSync(root, { recursive: true });
    const policy = parseBrowserWorkerPolicy();
    const ledger = createBrowserLedger(join(root, policy.ledgerDir));
    const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
    const screenshotBytes = Buffer.from(PNG, 'base64');
    const shot = join(root, 'ego-fixture.png');
    const researchUrl = 'https://research.example.test/brief';
    const verifyUrl = 'https://preview.example.test/report';
    const exec: NonNullable<DriverDeps['exec']> = async (command, args) => {
      let result;
      if (command === policy.providers.aside?.command
        && args[0] === 'repl' && args[1] === '--profile' && args[2] === PROFILE
        && args[3]?.includes(researchUrl)) {
        result = { ok: true, url: researchUrl, title: 'Research brief', text: 'Source findings', shotB64: PNG };
      } else if (command === policy.providers['ego-lite']?.command
        && args[0] === 'nodejs' && args[1] === '-e'
        && args[2]?.includes(verifyUrl) && args[2].includes('taskSpace(')) {
        writeFileSync(shot, screenshotBytes);
        result = { ok: true, url: verifyUrl, title: 'Report preview', text: 'Ready', shot, ownership: 'agent', foreignTabs: 0 };
      } else {
        throw new Error('Unexpected browser command in the one-machine scene');
      }
      return { stdout: `ELANOUS_BROWSER_RESULT ${JSON.stringify(result)}\n`, stderr: '', exitCode: 0, timedOut: false };
    };
    try {
      const drivers = buildBrowserDrivers(policy, { env: { NODE_ENV: 'test' }, profile: PROFILE, exec, which: (command) => command });
      const common = { store, ledger, policy, drivers };
      ctx.recorder.step('Research with an explicitly selected Aside profile');
      const research = await runBrowserTask({
        ...common, provider: 'aside', runId: 'research', url: researchUrl, goal: 'Read the research brief',
        command: `elanous work browser run ${researchUrl} --provider aside --profile ${PROFILE}`,
      });
      ctx.recorder.event('browser.aside-research', { body: research.provider, session: research.session, ok: research.ok });
      if (!research.ok || research.session?.isolation !== 'human' || research.session.profile !== PROFILE
        || research.textHead !== 'Source findings' || research.screenshotBytes !== screenshotBytes.length) {
        return { ok: false, diff: 'Aside did not return research and a screenshot from the chosen profile' };
      }

      ctx.recorder.step('Verify the preview in an agent-owned ego lite TaskSpace');
      const verification = await runBrowserTask({
        ...common, provider: 'ego-lite', runId: 'verify', url: verifyUrl, goal: 'Capture the report preview',
        command: `elanous work browser run ${verifyUrl} --provider ego-lite`,
        injection: { failRead: 'first' },
      });
      ctx.recorder.event('browser.ego-lite-verification', {
        body: verification.provider, session: verification.session, screenshotBytes: verification.screenshotBytes,
        attempts: verification.attempts,
      });
      if (!verification.ok || verification.session?.isolation !== 'machine' || verification.session.profile !== null
        || verification.session.ownership !== 'agent' || verification.session.foreignTabs !== 0
        || verification.screenshotBytes !== screenshotBytes.length || verification.attempts.length !== 2
        || verification.attempts[0]?.code !== 'read-failed' || verification.attempts[1]?.ok !== true) {
        return { ok: false, diff: 'ego lite did not recover and capture the preview in an isolated agent task' };
      }

      ctx.recorder.step('Read provider feedback from the persisted ledger');
      const summary = summarizeFriction(createBrowserLedger(ledger.dir).readFriction());
      ctx.recorder.event('browser.friction-feed', { summary });
      if (!summary.some((group) => group.provider === 'ego-lite' && group.kind === 'failed'
        && group.count === 1 && group.recovered === 1)) {
        return { ok: false, diff: 'Provider feedback is missing the recovered ego lite read failure' };
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];
