import { readFileSync } from 'node:fs';
import facts from './companion-vault-boundary.facts.yaml';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor, type Form } from '../../../browser-companion/companion-scene-fixture.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import {
  COMPANION_BROWSER_RUNTIMES, setCompanionToolDeps,
} from '../../../tool-runtime/companion-browser-runtimes.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export interface VaultBoundaryContext {
  readonly universeRoot: string;
  readonly recorder: Pick<SimWorldScenarioContext['recorder'], 'event'>;
}

const approved = new URL(facts.approved_url);
const denied = new URL(facts.denied_url);
// These canaries originate in the fixture and are checked independently of tool output.
const approvedSignIn = { username: 'VaultCanaryUser7093', password: 'VaultCanaryPass9162!' };
const deniedSignIn = { username: 'VaultCanaryUser5874', password: 'VaultCanaryPass6801!' };
const canaries = [...Object.values(approvedSignIn), ...Object.values(deniedSignIn)];

export async function runVaultBoundary(ctx: VaultBoundaryContext): Promise<SimWorldScenarioOutcome> {
  const fail = (diff: string) => ({ ok: false as const, diff });
  const logs: string[] = [];
  const reads: string[] = [];
  const saved = new Map([[approved.hostname, approvedSignIn], [denied.hostname, deniedSignIn]]);
  const hub = new CompanionHub({
    home: ctx.universeRoot,
    port: 0,
    log: (line) => logs.push(line),
    vault: {
      has: async (host) => ({ username: saved.has(host), password: saved.has(host) }),
      read: async (host) => { reads.push(host); return saved.get(host) ?? {}; },
    },
  });
  const blank = (): Form => ({ username: '', password: '', submitted: false });
  const forms = { 1: blank(), 2: blank() };
  const tabs = [approved, denied].map((url, index) => ({
    id: index + 1, url: url.href, title: 'Sign in', groupId: -1, windowId: 1, active: index === 0,
  }));
  const { chrome } = fakeChrome(tabs, forms);
  const fill = COMPANION_BROWSER_RUNTIMES.find(({ id }) => id === 'companion_browser_fill_credential');
  const snapshot = COMPANION_BROWSER_RUNTIMES.find(({ id }) => id === 'companion_browser_snapshot');
  if (!fill || !snapshot) return fail('The companion fill or snapshot runtime is missing.');
  const toolContext = { surface: 'mcp' } as const;
  const questions: Array<{ host: string; tabId: number; vaultReads: number; fieldsEmpty: boolean }> = [];
  try {
    const manifest = JSON.parse(readFileSync(
      new URL('../../../../apps/browser-extension/manifest.json', import.meta.url),
      'utf8',
    )) as { version: string };
    const { port, code } = hub.start();
    const ext = createCompanion({
      chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port },
      browserName: 'SimKit', version: manifest.version,
    });
    const unsubscribe = ext.subscribe(({ consent }) => {
      if (!consent) return;
      const form = forms[consent.tabId as keyof typeof forms];
      const observation = {
        host: consent.host, tabId: consent.tabId, vaultReads: reads.length,
        fieldsEmpty: Boolean(form && form.username === '' && form.password === '' && !form.submitted),
      };
      questions.push(observation);
      ctx.recorder.event('vault.consent-requested', observation);
      void ext.answerConsent(consent.requestId, consent.host === approved.hostname && consent.tabId === 1 ? 'always' : 'deny');
    });
    try {
      await ext.connect(code);
      await waitFor(() => ext.status().paired);
      for (const { id } of tabs) {
        if (!(await ext.share(id)).ok) return fail('Could not share the synthetic sign-in tabs.');
      }
      setCompanionToolDeps({ home: () => ctx.universeRoot });
      const results: unknown[] = [];
      for (const attempt of [1, 2]) {
        forms[1] = blank();
        const result = await fill.run({ tabId: 1 }, toolContext);
        results.push(result);
        if (!result || !('ok' in result) || result.ok !== true ||
          forms[1].username !== approvedSignIn.username || forms[1].password !== approvedSignIn.password ||
          forms[1].submitted || reads.length !== attempt || reads.some((host) => host !== approved.hostname) ||
          questions.length !== 1 || questions[0]?.host !== approved.hostname ||
          questions[0].tabId !== 1 || questions[0].vaultReads !== 0 || !questions[0].fieldsEmpty) {
          return fail('The approved site did not fill after consent and reuse only its own approval.');
        }
        ctx.recorder.event('vault.fill-verified', { attempt, tabId: 1 });
      }
      const refusal = await fill.run({ tabId: 2 }, toolContext);
      results.push(refusal);
      const second = questions.at(1);
      if (!refusal || !('code' in refusal) || refusal.code !== 'consent-denied' ||
        questions.length !== 2 || second?.host !== denied.hostname || second.tabId !== 2 ||
        second.vaultReads !== 2 || !second.fieldsEmpty || reads.length !== 2 ||
        forms[2].username !== '' || forms[2].password !== '' || forms[2].submitted) {
        return fail('The second site did not require its own consent or denial allowed a vault read or fill.');
      }
      ctx.recorder.event('vault.denial-verified', { tabId: 2 });

      const snap = await snapshot.run({ tabId: 1 }, toolContext);
      if (!snap || !('snapshot' in snap) || snap.snapshot !== 'textbox "Username"\ntextbox "Password"') {
        return fail('The snapshot did not return the expected field labels without values.');
      }
      if (!logs.some((line) => line.includes('sign-in filled')) || !logs.some((line) => line.includes('answer=deny'))) {
        return fail('The hub did not log fill and denial receipts.');
      }
      for (const [surface, output] of Object.entries({ results, logs, snapshot: snap })) {
        const text = JSON.stringify(output);
        if (canaries.some((literal) => text.includes(literal))) {
          return fail(`A synthetic credential appeared in companion ${surface}.`);
        }
      }
      ctx.recorder.event('vault.outputs-verified', { surfaces: ['results', 'logs', 'snapshot'] });
      return { ok: true };
    } finally {
      unsubscribe();
      await ext.stop();
    }
  } finally {
    setCompanionToolDeps(null);
    hub.stop();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-EXT-ACCOUNT-1',
  title: 'Companion vault fill requires site consent and keeps credentials out of agent outputs',
  run: runVaultBoundary,
}];
