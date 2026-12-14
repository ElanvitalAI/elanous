// ELANOUS-BROWSER-EXT-ACCOUNT-1 — Vault filling requires site-scoped consent and never exposes credential values.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { formatWithOptions } from 'node:util';
import {
  createCompanion, ExtSocket, fakeChrome, POLICY, waitFor, type Form, type Tab,
} from '../../../browser-companion/companion-scene-fixture.js';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { liveSiteVault } from '../../../browser-companion/site-vault.js';
import type { SiteVault } from '../../../browser-shared/site-credentials.js';
import {
  getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { resetBackendRegistry, selectBackendFromConfig, setSecretAsync } from '../../../nexus/config/secrets/index.js';
import { COMPANION_BROWSER_RUNTIMES, setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export type VaultBoundaryContext = Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>;

const SYNTHETIC_CREDS = {
  'beta.example.test': { username: 'synth-beta-user-4192', password: 'synth-beta-pass-8304!' },
  'alpha.example.test': { username: 'synth-alpha-user-3189', password: 'synth-alpha-pass-7246!' },
  'gamma.example.test': { username: 'synth-gamma-user-6051', password: 'synth-gamma-pass-9517!' },
} as const;

const CANARIES = Object.values(SYNTHETIC_CREDS).flatMap(({ username, password }) => [username, password]);

/** Wrap `fakeChrome` so `Accessibility.getFullAXTree` returns StaticText child nodes holding the filled values, proving
 *  `companion_browser_snapshot` actively strips field subtrees rather than relying on an empty AX mock. */
function fakeChromeWithAxValues(tabs: Tab[], forms: Record<number, Form>) {
  const base = fakeChrome(tabs, forms);
  const axResponses: string[] = [];
  const baseSend = base.chrome.debugger.sendCommand;
  const sendCommand = (async (target: { tabId: number }, method: string, params: Record<string, unknown>) => {
    const form = forms[target.tabId];
    if (method === 'Accessibility.getFullAXTree' && form) {
      const fields: ReadonlyArray<[string, string]> = [
        ['Username', form.username],
        ['Password', form.password],
      ];
      const response = {
        nodes: [
          ...fields.map(([name, value], index) => ({
            nodeId: String(index + 1),
            role: { value: 'textbox' },
            name: { value: name },
            value: { value },
            childIds: [String(fields.length + index + 1)],
          })),
          ...fields.map(([, value], index) => ({
            nodeId: String(fields.length + index + 1),
            parentId: String(index + 1),
            role: { value: 'StaticText' },
            name: { value: value },
          })),
        ],
      };
      axResponses.push(JSON.stringify(response));
      return response;
    }
    return baseSend(target, method, params);
  }) as typeof baseSend;
  return {
    chrome: { ...base.chrome, debugger: { ...base.chrome.debugger, sendCommand } },
    axResponses,
  };
}

export async function runBrowserExtVaultBoundary(ctx: VaultBoundaryContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
  const home = join(ctx.universeRoot, 'home');
  const configDir = join(ctx.universeRoot, 'config');
  mkdirSync(home, { recursive: true });
  mkdirSync(configDir, { recursive: true });

  const prevSource = getElanousConfigDirOverrideSource();
  const prevDir = prevSource ? getElanousConfigDir() : undefined;
  setElanousConfigDir(configDir);
  selectBackendFromConfig();

  const fillRuntime = COMPANION_BROWSER_RUNTIMES.find(({ id }) => id === 'companion_browser_fill_credential');
  const snapshotRuntime = COMPANION_BROWSER_RUNTIMES.find(({ id }) => id === 'companion_browser_snapshot');
  if (!fillRuntime || !snapshotRuntime) {
    if (prevDir && prevSource) setElanousConfigDir(prevDir, prevSource);
    else resetElanousConfigDir();
    resetBackendRegistry();
    return fail('runtime missing', 'companion fill or snapshot runtime missing');
  }

  const logs: string[] = [];
  const reads: string[] = [];
  const consoleLogs: string[] = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const originalConsole = methods.map((m) => console[m]);
  for (const method of methods) {
    console[method] = (...args: unknown[]) => {
      consoleLogs.push(formatWithOptions({ depth: null }, ...args));
    };
  }

  let hub: CompanionHub | null = null;
  let ext: ReturnType<typeof createCompanion> | null = null;
  let unsubscribe: (() => void) | null = null;

  try {
    for (const [host, creds] of Object.entries(SYNTHETIC_CREDS)) {
      await setSecretAsync(`site:${host}:username`, creds.username);
      await setSecretAsync(`site:${host}:password`, creds.password);
    }

    const innerVault = liveSiteVault(parseCompanionPolicy().credentials);
    const vault: SiteVault = {
      has: (host) => innerVault.has(host),
      read: (host) => {
        reads.push(host);
        return innerVault.read(host);
      },
    };

    hub = new CompanionHub({ home, port: 0, vault, log: (line) => logs.push(line) });
    const { port, code } = hub.start();

    const tabs: Tab[] = [
      { id: 7, url: 'https://beta.example.test/login', title: 'Beta', groupId: -1, windowId: 1, active: true },
      { id: 8, url: 'https://alpha.example.test/login', title: 'Alpha', groupId: -1, windowId: 1, active: false },
      { id: 9, url: 'https://gamma.example.test/login', title: 'Gamma', groupId: -1, windowId: 1, active: false },
    ];
    const forms: Record<number, Form> = {
      7: { username: '', password: '', submitted: false },
      8: { username: '', password: '', submitted: false },
      9: { username: '', password: '', submitted: false },
    };
    const { chrome, axResponses } = fakeChromeWithAxValues(tabs, forms);
    ext = createCompanion({
      chrome,
      WebSocketImpl: ExtSocket,
      policy: { ...POLICY, port },
      browserName: 'Chrome',
      version: '0.4.9',
    });

    const questions: string[] = [];
    const answers = ['deny', 'always', 'deny'] as const;
    let answerIdx = 0;
    let lastConsent: unknown = null;
    unsubscribe = ext.subscribe((state) => {
      if (state.consent && state.consent !== lastConsent) {
        lastConsent = state.consent;
        questions.push(state.consent.host);
        ctx.recorder.event('vault.consent-prompted', { host: state.consent.host, tabId: state.consent.tabId });
        const answer = answers[answerIdx++];
        const requestId = state.consent.requestId;
        if (answer) setTimeout(() => void ext?.answerConsent(requestId, answer), 5);
      }
    });

    setCompanionToolDeps({ home: () => home });
    const runTool = (runtime: typeof fillRuntime, tabId: number) =>
      runtime.run({ tabId }, { surface: 'mcp' }) as Promise<Record<string, unknown>>;

    await ext.connect(code);
    await waitFor(() => ext!.status().paired);
    for (const tab of tabs) {
      if (!(await ext.share(tab.id)).ok) return fail('share failed', 'expected shared tab');
    }

    const denied = await runTool(fillRuntime, 7);
    if (denied.code !== 'consent-denied' || reads.length !== 0 || forms[7]!.username !== '' || forms[7]!.password !== '' || forms[7]!.submitted) {
      return fail('fill executed without consent', 'expected denial without vault read or fill');
    }
    ctx.recorder.event('vault.consent-denied', { host: 'beta.example.test' });

    const allowedFirst = await runTool(fillRuntime, 8);
    if (
      allowedFirst.ok !== true
      || JSON.stringify(allowedFirst.filled) !== '["username","password"]'
      || forms[8]!.username !== SYNTHETIC_CREDS['alpha.example.test'].username
      || forms[8]!.password !== SYNTHETIC_CREDS['alpha.example.test'].password
    ) {
      return fail('allowed fill did not execute', 'expected both fields to be filled');
    }

    forms[8] = { username: '', password: '', submitted: false };
    const allowedRepeat = await runTool(fillRuntime, 8);
    if (
      allowedRepeat.ok !== true
      || forms[8]!.username !== SYNTHETIC_CREDS['alpha.example.test'].username
      || forms[8]!.password !== SYNTHETIC_CREDS['alpha.example.test'].password
      || questions.length !== 2
    ) {
      return fail('remembered consent failed', 'expected remembered consent reuse for alpha only');
    }
    ctx.recorder.event('vault.fill-executed', { host: 'alpha.example.test', attempts: 2 });

    const otherDenied = await runTool(fillRuntime, 9);
    if (
      otherDenied.code !== 'consent-denied'
      || forms[9]!.username !== ''
      || forms[9]!.password !== ''
      || JSON.stringify(reads) !== '["alpha.example.test","alpha.example.test"]'
      || JSON.stringify(questions) !== '["beta.example.test","alpha.example.test","gamma.example.test"]'
    ) {
      return fail('consent crossed sites', 'expected gamma to remain unfilled');
    }
    ctx.recorder.event('vault.site-scope-verified', { readsCount: reads.length });

    const snapshot = await runTool(snapshotRuntime, 8);
    if (snapshot.ok !== true || snapshot.snapshot !== 'textbox "Username"\ntextbox "Password"') {
      return fail('snapshot failed', 'expected field labels only without values');
    }
    if (
      axResponses.length !== 1
      || !axResponses[0]!.includes(SYNTHETIC_CREDS['alpha.example.test'].username)
      || !axResponses[0]!.includes(SYNTHETIC_CREDS['alpha.example.test'].password)
    ) {
      return fail('snapshot boundary vacuous', 'expected both filled credentials in raw AX response');
    }

    for (const surface of [JSON.stringify([denied, allowedFirst, allowedRepeat, otherDenied]), JSON.stringify(logs), JSON.stringify(consoleLogs), JSON.stringify(snapshot)]) {
      if (CANARIES.some((literal) => surface.includes(literal))) {
        return fail('credential appeared in output', 'credential boundary violated');
      }
    }

    ctx.recorder.event('vault.outputs-clean', { surfaces: ['results', 'logs', 'console', 'snapshot'] });
    return { ok: true };
  } finally {
    try {
      unsubscribe?.();
      await ext?.stop();
      hub?.stop();
      setCompanionToolDeps(null);
      resetBackendRegistry();
      if (prevDir && prevSource) setElanousConfigDir(prevDir, prevSource);
      else resetElanousConfigDir();
    } finally {
      methods.forEach((method, i) => {
        console[method] = originalConsole[i]!;
      });
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-EXT-VAULT-BOUNDARY',
  title: 'Vault filling requires site consent and never exposes credential values',
  run: runBrowserExtVaultBoundary,
}];
