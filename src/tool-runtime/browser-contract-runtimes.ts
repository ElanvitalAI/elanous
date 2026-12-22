// ELANOUS-BROWSER-ONE-CONTRACT — browser_bodies · browser_act · browser_move over every browser body.
// The router (src/browser-contract/contract.ts) picks the body; this file only wires the live ports: the desktop_browser_*
// and companion_browser_* runtimes, and the ego lite / Aside drivers of graphs/policies/browser-workers.yaml.

import { BrowserContract, CONTRACT_ACTIONS, defaultShotPath, parseContractPolicy, type ContractAction, type ContractPorts, type VisitDriverPort } from '../browser-contract/contract.js';
import { fileProfileStore, parseProfilesPolicy, ProfileBook } from '../browser-contract/profiles.js';
import { BROWSER_MODEL_STEPS, parseWorldPolicy, type BrowserModelStep } from '../browser-world/policy.js';
import { browserRunContext, StepLedger, validBrowserActorKey } from '../browser-world/receipts.js';
import { liveBrowserPlaybooks, playbookSite } from '../browser-world/live-playbooks.js';
import { liveBrowserBrains, runBrowserModelStep, type BrowserBrainPorts } from '../nexus/worker-registry/browser-router-step.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { BROWSER_CONTRACT_TOOL_NAMES, type BrowserContractToolName } from './browser-contract-catalog.js';
import { COMPANION_BROWSER_RUNTIMES, companionHubPresent } from './companion-browser-runtimes.js';
import { DESKTOP_BROWSER_RUNTIMES, desktopBrowserBridgePresent } from './desktop-browser-runtimes.js';
import type { ToolRunResult, ToolRuntime } from './types.js';

export { BROWSER_CONTRACT_TOOL_NAMES, BROWSER_CONTRACT_MCP_CATALOG_ENTRIES } from './browser-contract-catalog.js';

const RUNTIMES = new Map<string, ToolRuntime>([...DESKTOP_BROWSER_RUNTIMES, ...COMPANION_BROWSER_RUNTIMES].map((r) => [r.id, r]));

const visitDrivers = new Map<string, Promise<Record<string, VisitDriverPort>>>();
let profileBook: ProfileBook | null | undefined;

export function liveContractPorts(): ContractPorts {
  return {
    async runTool(tool, args) {
      const rt = RUNTIMES.get(tool);
      if (!rt) return { ok: false, code: 'missing-feature', output: `no tool ${tool}` };
      try {
        return await rt.run(args, { surface: 'mcp' } as never) as Record<string, unknown>;
      } catch (err) {
        return { ok: false, code: 'failed', output: err instanceof Error ? err.message : String(err) };
      }
    },
    present: (body) => body === 'desktop' ? desktopBrowserBridgePresent() : body === 'companion' ? companionHubPresent() : false,
    async visitDriver(provider, box) {
      // A named profile drives its own Aside sub-profile (ELANOUS-BROWSER-PROFILES); no box = the env-chosen profile.
      const key = box ? `${box.profile}\u0000${box.account ?? ''}` : '';
      let drivers = visitDrivers.get(key);
      if (!drivers) {
        drivers = import('../nexus/worker-registry/browser-providers.js').then((m) => m.buildBrowserDrivers(m.parseBrowserWorkerPolicy(), box ? { profile: box.profile, ...(box.account ? { account: box.account } : {}) } : {}) as unknown as Record<string, VisitDriverPort>);
        visitDrivers.set(key, drivers);
      }
      return (await drivers)[provider] ?? null;
    },
    profiles() {
      if (profileBook === undefined) {
        try {
          const policy = parseProfilesPolicy();
          profileBook = new ProfileBook(policy, fileProfileStore(getElanousConfigDir(), policy));
        } catch {
          profileBook = null;
        }
      }
      return profileBook;
    },
    shotPath: (body) => defaultShotPath(body, Date.now()),
    configDir: () => { try { return getElanousConfigDir(); } catch { return null; } },
    now: () => Date.now(),
  };
}

let contract: BrowserContract | null = null;
function live(): BrowserContract {
  contract ??= new BrowserContract(parseContractPolicy(), liveContractPorts());
  return contract;
}
/** Test seam: a contract over fake ports (null = back to live). */
export function setBrowserContract(next: BrowserContract | null): void { contract = next; }

/** Catalog probe: a body can exist here (desktop bridge · companion hub · ego lite or Aside on PATH). No network. */
export function anyBrowserBodyPresent(): boolean {
  if (desktopBrowserBridgePresent() || companionHubPresent()) return true;
  const which = (globalThis as { Bun?: { which(cmd: string): string | null } }).Bun?.which;
  return Boolean(which && (which('ego-browser') || which('aside')));
}

const PAGE_ARGS = ['url', 'selector', 'text', 'submit', 'clear', 'tabId', 'consentCardId', 'reason', 'prompt', 'goal', 'instance', 'runId', 'actorId', 'asideProfile', 'asideAccount'] as const;

async function run(name: BrowserContractToolName, req: Record<string, unknown>): Promise<ToolRunResult> {
  const c = live();
  if (name === 'browser_bodies') return c.bodies();
  if (name === 'browser_move') {
    const to = req.to;
    if (to !== 'desktop' && to !== 'companion') return { ok: false, code: 'bad-request', output: 'to must be "desktop" (Continue in Elanous) or "companion" (do this step in the person\'s browser)' };
    return c.move(to, typeof req.url === 'string' ? req.url : undefined);
  }
  const args: Record<string, unknown> = {};
  for (const k of PAGE_ARGS) if (req[k] !== undefined) args[k] = req[k];
  return runBrowserAction(c, req, args);
}

export async function runBrowserAction(
  contract: Pick<BrowserContract, 'act'>,
  req: Record<string, unknown>,
  args: Record<string, unknown>,
  brains: BrowserBrainPorts = liveBrowserBrains,
  configDir: () => string = getElanousConfigDir,
): Promise<ToolRunResult> {
  const requested = req.action;
  if (requested === 'result') {
    const ref = browserRunContext(args);
    if (!ref) return { ok: false, code: 'bad-request', output: 'Supply a browser actor ID and run ID.' };
    const { browserRunResultCard } = await import('../browser-world/run-result-card.js');
    return { card: browserRunResultCard(new StepLedger(configDir(), parseWorldPolicy()), ref.run, ref.actorId) };
  }
  if (requested === 'playbook-fact') {
    const site = playbookSite(args.url);
    if (!site || !validBrowserActorKey(args.actorId)) {
      return { ok: false, code: 'bad-request', output: 'Supply a browser actor ID and an HTTP or HTTPS page URL.' };
    }
    const { service, publish } = liveBrowserPlaybooks(configDir());
    return { ok: true, fact: service.read({ actorId: args.actorId, site }, publish) };
  }
  if ((args.actorId !== undefined || args.runId !== undefined) && !browserRunContext(args)) {
    return { ok: false, code: 'bad-request', output: 'Supply both a valid browser actor ID and a run ID to group receipts.' };
  }
  const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
  const step = requested === 'snapshot' && goal ? 'read-snapshot' : requested as BrowserModelStep;
  const target = {
    need: typeof req.need === 'string' ? req.need : undefined,
    body: typeof req.body === 'string' ? req.body : undefined,
    args,
    ...(typeof req.profile === 'string' ? { profile: req.profile, owner: typeof req.owner === 'string' ? req.owner : undefined } : {}),
  };
  if (!BROWSER_MODEL_STEPS.includes(step)) return contract.act({ action: requested as ContractAction, ...target });
  if (!goal) return { ok: false, code: 'bad-request', output: 'Describe what this browser step should accomplish.' };
  const worldPolicy = parseWorldPolicy();
  return runBrowserModelStep({
    action: step, goal, policy: worldPolicy, brains,
    ledger: new StepLedger(configDir(), worldPolicy),
    snapshot: () => contract.act({
      ...target, action: 'snapshot', args: {
        tabId: args.tabId,
        ...(args.runId && args.actorId ? { runId: args.runId, actorId: args.actorId } : {}),
      },
    }),
  });
}

const policy = parseContractPolicy();
const SPECS: Record<BrowserContractToolName, LLMToolSpec> = {
  browser_bodies: {
    name: 'browser_bodies',
    description: 'Which browsers can take a step right now (Elanous desktop · the person\'s own browser through the Elanous extension · ego lite · Aside) and which one each need would pick, with the reason. Read-only.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  browser_act: {
    name: 'browser_act',
    description: `One browser action on whichever browser fits. need = ${Object.values(policy.needs).map((n) => `"${n.id}" (${n.help})`).join(' · ')}. Use snapshot with a goal to extract facts, judge-page to evaluate evidence, and draft-form to prepare field values. These steps use a model and return text. Page actions (snapshot · click · type · screenshot · handoff) stay on the browser that opened the page. The result names the browser used and why. Signed-in shared-tab operations require a fresh approval card. Use handoff for secrets.`,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...CONTRACT_ACTIONS, ...BROWSER_MODEL_STEPS, 'playbook-fact', 'result'], description: 'open/visit (url) · snapshot · screenshot · click (selector) · type (selector, text) · state · tabs · handoff (reason, prompt) · takeover · read-snapshot / judge-page / draft-form (goal) · playbook-fact (url, actorId) · result (actorId, runId): completed run card with recipe, Weave and video draft actions' },
        need: { type: 'string', enum: Object.keys(policy.needs), description: `How the step must be done (default ${policy.defaultNeed}).` },
        body: { type: 'string', enum: Object.keys(policy.bodies), description: 'Force one browser (normally leave empty).' },
        url: { type: 'string' },
        selector: { type: 'string', description: 'CSS selector' },
        text: { type: 'string' },
        submit: { type: 'boolean' },
        clear: { type: 'boolean' },
        tabId: { type: 'number', description: 'Shared tab id (person\'s browser only)' },
        consentCardId: { type: 'string', description: 'After the person approves a signed-in step card, retry the same action with this card ID.' },
        reason: { type: 'string', description: 'handoff reason: login · 2fa · captcha · agent-request' },
        prompt: { type: 'string', description: 'handoff: what the person should do' },
        goal: { type: 'string', description: 'What to read, evaluate, or draft from the current page' },
        actorId: { type: 'string', description: 'Browser session correlation ID for receipts and playbook facts' },
        runId: { type: 'string', description: 'Task run ID shared by browser actions on the same actor' },
        profile: { type: 'string', description: 'Work in this named browser profile — one box per account (lower-case name). Created on first use, reused after. Runs in its own Aside sub-profile (the Elanous agent tab gets per-profile boxes in a later stage).' },
        owner: { type: 'string', description: 'The Elan that owns the profile when no signed-in member is known (a verified member always owns their own; another owner\'s profile is refused).' },
        asideProfile: { type: 'string', description: 'When creating a profile: the existing Aside sub-profile it maps to (default elanous-<profile>).' },
        asideAccount: { type: 'string', description: 'When creating a profile: the Aside account id.' },
      },
      required: ['action'],
    },
  },
  browser_move: {
    name: 'browser_move',
    description: 'Move the current task between browsers: to "desktop" = Continue in Elanous (brings that one site\'s sign-in over with the person\'s consent, opens the same page in the agent tab) · to "companion" = do this step in the person\'s own browser (opens the page in their shared tab).',
    parameters: { type: 'object', properties: { to: { type: 'string', enum: ['desktop', 'companion'] }, url: { type: 'string', description: 'Page to move (default: the current page)' } }, required: ['to'] },
  },
};

export const BROWSER_CONTRACT_RUNTIMES: ToolRuntime[] = BROWSER_CONTRACT_TOOL_NAMES.map((name) => ({
  id: name,
  spec: SPECS[name],
  surfaces: ['tui', 'mcp'],
  // ELANOUS-BROWSER-PROFILES: a verified caller (member · app owner) owns the profile — the model cannot name another owner.
  run: (req: Record<string, unknown>, context) => {
    const verified = context?.appDeploymentOwner?.memberId ?? context?.verifiedOwner?.id;
    return run(name, verified ? { ...(req ?? {}), owner: verified } : (req ?? {}));
  },
}));
