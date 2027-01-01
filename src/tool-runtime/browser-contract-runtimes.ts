// ELANOUS-BROWSER-ONE-CONTRACT — browser_bodies · browser_act · browser_move over every browser body.
// The router (src/browser-contract/contract.ts) picks the body; this file only wires the live ports: the desktop_browser_*
// and companion_browser_* runtimes, and the ego lite / Aside drivers of graphs/policies/browser-workers.yaml.

import { BrowserContract, CONTRACT_ACTIONS, defaultShotPath, parseContractPolicy, type ContractAction, type ContractPorts, type VisitDriverPort } from '../browser-contract/contract.js';
import { fileProfileStore, parseProfilesPolicy, ProfileBook } from '../browser-contract/profiles.js';
import { BROWSER_MODEL_STEPS, parseWorldPolicy, type BrowserModelStep } from '../browser-world/policy.js';
import { browserRunContext, StepLedger, validBrowserActorKey } from '../browser-world/receipts.js';
import { liveBrowserPlaybooks, playbookSite } from '../browser-world/live-playbooks.js';
import { officeRecipeFor, officeFormEffects } from '../browser-shared/office-webapp-pack.js';
import { liveBrowserBrains, runBrowserModelStep, type BrowserBrainPorts } from '../nexus/worker-registry/browser-router-step.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { HAND_HELD, handHold } from '../browser-shared/hand-hold.js';
import { insideScope, scopeOf, stoppedScope } from '../rtcu/run-scope.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { BROWSER_CONTRACT_TOOL_NAMES, type BrowserContractToolName } from './browser-contract-catalog.js';
import { runBrowserSteps, type BrowserStep } from './browser-steps.js';
import { COMPANION_BROWSER_RUNTIMES, companionHubPresent } from './companion-browser-runtimes.js';
import { DESKTOP_BROWSER_RUNTIMES, desktopBrowserBridgePresent } from './desktop-browser-runtimes.js';
import { browserChatApproval } from '../browser-shared/browser-chat-approval.js';
import { randomUUID } from 'node:crypto';
import { detectLocale } from '../expression/locale.js';
import type { ToolRunResult, ToolRuntime } from './types.js';

export { BROWSER_CONTRACT_TOOL_NAMES, BROWSER_CONTRACT_MCP_CATALOG_ENTRIES } from './browser-contract-catalog.js';

const RUNTIMES = new Map<string, ToolRuntime>([...DESKTOP_BROWSER_RUNTIMES, ...COMPANION_BROWSER_RUNTIMES].map((r) => [r.id, r]));

const visitDrivers = new Map<string, Promise<Record<string, VisitDriverPort>>>();
let profileBook: ProfileBook | null | undefined;

export function liveBrowserProfileBook(): ProfileBook | null {
  if (profileBook === undefined) {
    try {
      const policy = parseProfilesPolicy();
      profileBook = new ProfileBook(policy, fileProfileStore(getElanousConfigDir(), policy));
    } catch { profileBook = null; }
  }
  return profileBook;
}

export function resetLiveBrowserProfileBook(): void { profileBook = undefined; }

export async function askLiveAsideConsent(profile: string, owner: string): Promise<boolean> {
  const chat = browserChatApproval.getStore();
  if (!chat || chat.interactive === false || chat.signal.aborted || chat.stopped()) return false;
  const locale = detectLocale();
  const ko = locale === 'ko';
  const answer = await chat.request({ toolCallId: `browser-box-${randomUUID()}`, toolName: 'browser_box_consent', toolArgs: {
    profile, owner, locale,
    prompt: ko ? `“${profile}” 상자에 Elanous를 쓸 수 없을 때 브라우저 Aside를 사용할까요?` : `Use the browser Aside for the “${profile}” box when Elanous cannot run?`,
    yes: ko ? 'Aside 사용' : 'Use Aside', no: ko ? '지금은 안 함' : 'Not now',
  }, timeoutMs: 120000 });
  return answer === 'allow-once';
}

export function liveContractPorts(): ContractPorts {
  return {
    async runTool(tool, args, context) {
      const rt = RUNTIMES.get(tool);
      if (!rt) return { ok: false, code: 'missing-feature', output: `no tool ${tool}` };
      try {
        const verified = context?.verifiedMember;
        return await rt.run({ ...args, ...(verified ? { spaceMember: verified } : {}) }, { surface: 'mcp', ...(verified ? { verifiedOwner: { id: verified } } : {}) } as never) as Record<string, unknown>;
      } catch (err) {
        return { ok: false, code: 'failed', output: err instanceof Error ? err.message : String(err) };
      }
    },
    present: (body) => body === 'desktop' ? desktopBrowserBridgePresent() : body === 'companion' ? companionHubPresent() : false,
    held: () => handHold(effectiveInstanceRoot()).held ? HAND_HELD : null,
    async visitDriver(provider, box) {
      // A named browser box drives its own Aside sub-profile (ELANOUS-BROWSER-PROFILES); an unnamed call has no Aside fallback.
      const key = box ? `${box.profile}\u0000${box.account ?? ''}` : '';
      let drivers = visitDrivers.get(key);
      if (!drivers) {
        drivers = import('../nexus/worker-registry/browser-providers.js').then((m) => m.buildBrowserDrivers(m.parseBrowserWorkerPolicy(), box ? { profile: box.profile, ...(box.account ? { account: box.account } : {}) } : {}) as unknown as Record<string, VisitDriverPort>);
        visitDrivers.set(key, drivers);
      }
      return (await drivers)[provider] ?? null;
    },
    profiles() {
      return liveBrowserProfileBook();
    },
    async askAsideConsent(profile, owner, boxes) {
      return askLiveAsideConsent(profile, owner);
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

const PAGE_ARGS = ['url', 'selector', 'text', 'submit', 'clear', 'path', 'recipe', 'tabId', 'consentCardId', 'reason', 'prompt', 'goal', 'instance', 'runId', 'actorId', 'asideProfile', 'asideAccount'] as const;

async function run(name: BrowserContractToolName, req: Record<string, unknown>): Promise<ToolRunResult> {
  const c = live();
  if (name === 'browser_bodies') return c.bodies();
  if (name === 'browser_steps') {
    return runBrowserSteps(c, (req.steps ?? []) as BrowserStep[]);
  }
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
  contract: Pick<BrowserContract, 'act'> & Partial<Pick<BrowserContract, 'task'>>,
  req: Record<string, unknown>,
  args: Record<string, unknown>,
  brains: BrowserBrainPorts = liveBrowserBrains,
  configDir: () => string = getElanousConfigDir,
): Promise<Record<string, unknown>> {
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
  const ref = browserRunContext(args);
  const scope = ref && scopeOf(ref.run);
  if (ref && stoppedScope(ref.run)) return { ok: false, code: 'outside-approval', output: 'This run was stopped.' };
  if (ref && scope) {
    let url: unknown = args.url;
    if (url === undefined) {
      try {
        const steps = new StepLedger(configDir(), parseWorldPolicy()).list({ run: ref.run });
        url = steps.sort((a, b) => b.at.localeCompare(a.at))[0]?.url;
      } catch { url = undefined; }
    }
    const decision = insideScope(scope, ref.run, { kind: 'site', url }, Date.now());
    if (!decision.ok) return { ok: false, code: 'outside-approval', output: decision.why };
  }
  if (requested === 'fill-form') return fillOfficeForm(contract, req, args, configDir());
  const checkedAct: typeof contract.act = async request => {
    const result = await contract.act(request);
    if (ref && scope && result.url !== undefined) {
      const decision = insideScope(scope, ref.run, { kind: 'site', url: result.url }, Date.now());
      if (!decision.ok) return { ok: false, code: 'outside-approval', output: decision.why };
    }
    return result;
  };
  const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
  const step = requested === 'snapshot' && goal ? 'read-snapshot' : requested as BrowserModelStep;
  const target = {
    need: typeof req.need === 'string' ? req.need : undefined,
    body: typeof req.body === 'string' ? req.body : undefined,
    args,
    ...(typeof req.profile === 'string' ? { profile: req.profile, owner: typeof req.owner === 'string' ? req.owner : undefined } : {}),
    ...(typeof req.verifiedOwner === 'string' ? { verifiedOwner: req.verifiedOwner } : {}),
  };
  if (!BROWSER_MODEL_STEPS.includes(step)) return checkedAct({ action: requested as ContractAction, ...target });
  if (!goal) return { ok: false, code: 'bad-request', output: 'Describe what this browser step should accomplish.' };
  const worldPolicy = parseWorldPolicy();
  return runBrowserModelStep({
    action: step, goal, policy: worldPolicy, brains,
    ledger: new StepLedger(configDir(), worldPolicy),
    snapshot: async () => {
      // Aside profile visits are single-use; its driver cannot snapshot a closed tab.
      // Read and answer from one visit instead, preserving profile ownership and scope checks.
      if (typeof req.profile === 'string' && typeof args.url === 'string') {
        const page = await checkedAct({ ...target, action: 'visit' });
        if (page.ok !== true) return page;
        const signIn = page.signIn as { needed?: unknown } | undefined;
        if (signIn?.needed !== false) return { ...page, ok: false, code: 'login-required', output: 'The selected profile is not confirmed signed in. Check the site in Aside before continuing.' };
        if (page.body === 'aside' && (page.session as { passwordFields?: unknown } | undefined)?.passwordFields !== 0) return { ...page, ok: false, code: 'sign-in-unknown', output: 'The selected profile sign-in state could not be confirmed.' };
        if (typeof page.text !== 'string' || !page.text.trim()) return { ...page, ok: false, code: 'snapshot-missing', output: 'The selected profile returned no readable page text.' };
        return { ...page, snapshot: page.text };
      }
      return checkedAct({
        ...target, action: 'snapshot', args: {
          tabId: args.tabId,
          ...(args.runId && args.actorId ? { runId: args.runId, actorId: args.actorId } : {}),
        },
      });
    },
  });
}

/** One known office form, filled in from its saved recipe in the agent's own tab. The person sends it. */
async function fillOfficeForm(contract: Parameters<typeof runBrowserAction>[0], req: Record<string, unknown>, args: Record<string, unknown>, root: string): Promise<Record<string, unknown>> {
  const url = typeof args.url === 'string' ? args.url : '';
  const recipe = contract.task ? officeRecipeFor(root, url) : null;
  if (!recipe || !contract.task) {
    return { ok: false, code: 'no-recipe', output: 'No saved form for this page. Fill it in with open, snapshot and type, or ask the person to save it: eln browser form-site <url> <form>.' };
  }
  const values = (req.values && typeof req.values === 'object' ? req.values : {}) as Record<string, string>;
  const keys = recipe.fields.map(field => field.key);
  if (keys.some(key => typeof values[key] !== 'string' || !values[key].trim()) || Object.keys(values).some(key => !keys.includes(key))) {
    return { ok: false, code: 'bad-request', output: `Give values for exactly these fields of the ${recipe.form} form: ${keys.join(', ')}.` };
  }
  const run = args.runId && args.actorId ? { runId: args.runId, actorId: args.actorId } : {};
  const body = 'desktop';
  const opened = await contract.act({ action: 'open', need: 'signed-in', body, args: { url, ...run } });
  // A sign-in page is not the form. The saved sign-in or the person comes first, then this is asked again.
  if (opened.ok !== true || opened.handoff || opened.signIn || opened.otpCode) return { ...opened, filled: [] };
  if (!officeRecipeFor(root, String(opened.url ?? ''))) {
    return { ok: false, code: 'other-page', filled: [], output: 'The site opened another page, probably its sign-in. Nothing was typed. Finish that page, then try again.' };
  }
  const { effects, filled } = officeFormEffects(recipe, values, (action, more) => contract.act({ action, body, args: { ...more, ...run } }));
  const { rows, value } = await contract.task({ url, goal: `Fill in the ${recipe.form} form`, readOnly: false }, effects, { body });
  const handed = rows.at(-1)?.outcome === 'handed-off';
  const done = filled.length === keys.length;
  return {
    ok: done && handed, ...(done && handed ? {} : { code: done ? 'handoff-failed' : 'form-incomplete' }), form: recipe.form, filled, sent: false, stages: rows.map(row => `${row.stage}:${row.outcome}`),
    ...(handed ? { handoff: (value as { handoff?: unknown }).handoff ?? true } : {}),
    output: done ? 'The form is filled in and was not sent. The person checks and sends it.' : `Filled ${filled.length} of ${keys.length} fields. Nothing was sent. The person finishes the form.`,
  };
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
    description: `One browser action on whichever browser fits. need = ${Object.values(policy.needs).map((n) => `"${n.id}" (${n.help})`).join(' · ')}. Use snapshot with a goal to extract facts, judge-page to evaluate evidence, and draft-form to prepare field values. To answer a question from a site in a named Aside profile, use read-snapshot with url, goal, profile and owner in one call; asideProfile selects the existing Aside profile when creating the named profile. These steps use a model and return text. Page actions (snapshot · click · type · screenshot · handoff) stay on the browser that opened the page. The result names the browser used and why. Signed-in shared-tab operations require a fresh approval card. Use handoff for secrets.`,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...CONTRACT_ACTIONS, ...BROWSER_MODEL_STEPS, 'playbook-fact', 'result', 'fill-form'], description: 'open/visit (url) · snapshot · screenshot · click (selector) · type (selector, text) · state · tabs · handoff (reason, prompt) · takeover · read-snapshot / judge-page / draft-form (goal) · playbook-fact (url, actorId) · result (actorId, runId): completed run card with recipe, Weave and video draft actions · fill-form (url, values): fill in an office form the person saved, then hand it to them to check and send' },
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
        values: { type: 'object', additionalProperties: { type: 'string' }, description: 'fill-form: the value for each field of the saved form' },
        goal: { type: 'string', description: 'What to read, evaluate, or draft from the current page' },
        actorId: { type: 'string', description: 'Browser session correlation ID for receipts and playbook facts' },
        runId: { type: 'string', description: 'Task run ID shared by browser actions on the same actor' },
        profile: { type: 'string', description: 'Work in this named browser box — one box per account (lower-case name). Created on first use, reused after, with its own Elanous partition; Aside is a consented fallback.' },
        owner: { type: 'string', description: 'The Elan that owns the profile when no signed-in member is known (a verified member always owns their own; another owner\'s profile is refused).' },
        asideProfile: { type: 'string', description: 'When creating a profile: the existing Aside sub-profile it maps to (default elanous-<profile>).' },
        asideAccount: { type: 'string', description: 'When creating a profile: the Aside account id.' },
      },
      required: ['action'],
    },
  },
  browser_steps: {
    name: 'browser_steps',
    description: 'Run the browser steps you already know in ONE call, in order, on the one browser contract (the router picks the body per step, exactly like browser_act). Use it instead of several browser_act calls for a planned sequence, e.g. open → wait → snapshot. A handoff/consent answer or any failure stops the list there; re-send the remaining steps in a new call.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          maxItems: policy.stepsMax,
          description: `The steps in order (max ${policy.stepsMax}). Each: action of state/open/snapshot/screenshot/click/type/wait with its browser_act arguments (url · selector · text · submit · clear · tabId · goal).`,
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['state', 'open', 'snapshot', 'screenshot', 'click', 'type', 'wait'], description: 'open (url) · snapshot · screenshot · click (selector) · type (selector, text) · state · wait (let the page settle — machine-side, any position)' },
              url: { type: 'string' },
              selector: { type: 'string', description: 'CSS selector' },
              text: { type: 'string' },
              submit: { type: 'boolean' },
              clear: { type: 'boolean' },
              tabId: { type: 'number', description: 'Shared tab id (person\'s browser only)' },
              goal: { type: 'string', description: 'What to read from the current page (snapshot)' },
            },
            required: ['action'],
          },
        },
      },
      required: ['steps'],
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
    const { owner: _untrustedOwner, verifiedOwner: _untrustedVerifiedOwner, spaceMember: _untrustedSpaceMember, ...withoutOwner } = req ?? {};
    return run(name, verified ? { ...withoutOwner, owner: verified, verifiedOwner: verified, spaceMember: verified } : withoutOwner);
  },
}));
