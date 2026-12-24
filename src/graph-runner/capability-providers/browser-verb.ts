// W2: a Weave web step calls the same policy-selected tool as MCP.
// Observe: StepLedger receipt + node evidence. Judge: browser_act result, never page text.
// Repair: failed/waiting outcomes stop the success edge; the receipt carries the handoff.
import { BROWSER_CONTRACT_RUNTIMES } from '../../tool-runtime/browser-contract-runtimes.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../../tool-runtime/desktop-browser-runtimes.js';
import { validateAndNormalizeToolArgs, type CodexStrictValidatePolicy } from '../../tool-runtime/codex-strict-arg-validate.js';
import validation from '../../../graphs/policies/codex-tools-strict-arg-validate.yaml';
import { StepLedger } from '../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../browser-world/policy.js';
import { fileBrowserProfileBooks, withBrowserProfile, type BrowserPort } from '../../graph-v2/browser-profile-port.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityProviderDeclaration } from '../capabilities.js';
import { detectHumanWall, resolveBrowserWall, type WallResult } from './browser-human-stop.js';
import type { ToolRuntime } from '../../tool-runtime/types.js';

const tool = BROWSER_CONTRACT_RUNTIMES.find(runtime => runtime.id === 'browser_act')!;
const defaultFillTool = DESKTOP_BROWSER_RUNTIMES.find(runtime => runtime.id === 'desktop_browser_fill_credential');
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export interface BrowserVerbDeps {
  readonly browserAct?: Pick<ToolRuntime, 'id' | 'spec' | 'run'>;
  readonly fillCredential?: Pick<ToolRuntime, 'id' | 'run'>;
}

export function createBrowserVerbRegistry(deps: BrowserVerbDeps = {}) {
  const actTool = deps.browserAct ?? tool;
  const fillTool = deps.fillCredential ?? defaultFillTool;
  const provider: GraphCapabilityProviderDeclaration = {
    id: 'browser-tool-door', provides: ['web.browser@1'], tier: 'free',
    // An invoked web action must never be replayed through provider fallback.
    post: [{ when: { path: 'outcome', equals: 'done' }, require: { path: 'result.receipt.status', equals: 'ok' } }],
    async invoke(context) {
      if (!context.stateRoot) throw new Error('Browser steps require a runner-owned state root');
      const input = object(context.nodeInput ?? context.input);
      if (input.browser !== undefined && !('browser' in context)) {
        return withBrowserProfile(provider, fileBrowserProfileBooks(context.stateRoot)).invoke(context);
      }
      if (Object.hasOwn(object(input.args), 'profile')) {
        return { ok: true, outcome: 'failed', result: { code: 'use-browser-port' } };
      }
      const port = (context as typeof context & { browser?: BrowserPort }).browser;
      // Correlation and ownership come from the runner, not graph/model arguments.
      const args = { ...object(input.args), action: input.action, runId: context.runId, actorId: context.nodeId,
        ...(port ? { profile: port.profile } : {}) };
      delete (args as Record<string, unknown>).owner;
      // A profile is declared on the node port; args cannot select an unconsented box.
      const checked = validateAndNormalizeToolArgs(actTool.spec, args, validation as CodexStrictValidatePolicy);
      if (!checked.ok || !checked.normalizedArgs) {
        return { ok: true, outcome: 'failed', result: { code: 'bad-request' } };
      }
      const request = checked.normalizedArgs;
      context.signal?.throwIfAborted();
      const started = Date.now();
      const runCtx = {
        surface: 'mcp' as const,
        ...(context.verifiedOwnerId ? { verifiedOwner: { id: context.verifiedOwnerId } } : {}),
      };
      let uncertain = false;
      const reply = object(await actTool.run(request, runCtx).catch(() => { uncertain = true; return { ok: false }; }));
      const actionName = String(input.action);
      const wall = actionName === 'takeover' || actionName === 'state'
        ? null
        : detectHumanWall({
            ...reply,
            uncertain,
            action: actionName,
            url: typeof reply.url === 'string' ? reply.url : typeof request.url === 'string' ? request.url : undefined,
          });
      let wallResolution: WallResult | undefined;
      if (wall) {
        wallResolution = await resolveBrowserWall(wall, {
          tryVaultAutofill: fillTool
            ? async (w) => {
                const fillRes = object(await fillTool.run({
                  submit: true,
                  ...(request.tabId !== undefined ? { tabId: request.tabId } : {}),
                  ...(w.host ? { host: w.host } : {}),
                }, runCtx).catch(() => ({ ok: false, code: 'vault-autofill-failed' })));
                const signInObj = object(fillRes.signIn);
                const handoffObj = object(fillRes.handoff);
                return {
                  ok: fillRes.ok === true && handoffObj.mode !== 'handed-off' && signInObj.stillOnForm !== true,
                  stillOnForm: signInObj.stillOnForm === true,
                  reason: typeof fillRes.code === 'string' ? fillRes.code : undefined,
                  handoff: fillRes.handoff ? handoffObj as { mode?: string; reason?: string; handoffId?: string; prompt?: string } : undefined,
                };
              }
            : undefined,
          handoffToHuman: async (w) => {
            const handRes = object(await actTool.run({
              action: 'handoff',
              reason: w.kind === 'handoff' ? w.reason : w.kind,
              ...(w.prompt ? { prompt: w.prompt } : {}),
              ...(request.tabId !== undefined ? { tabId: request.tabId } : {}),
              ...(request.body !== undefined ? { body: request.body } : {}),
              ...(port ? { profile: port.profile } : {}),
              runId: context.runId,
              actorId: context.nodeId,
            }, runCtx).catch(() => ({ ok: false })));
            const handoffObj = object(handRes.handoff);
            return {
              ok: handRes.ok === true || handoffObj.mode === 'handed-off',
              handoffId: typeof handRes.handoffId === 'string' ? handRes.handoffId : typeof handoffObj.handoffId === 'string' ? handoffObj.handoffId : undefined,
              mode: typeof handoffObj.mode === 'string' ? handoffObj.mode : undefined,
              reason: typeof handoffObj.reason === 'string' ? handoffObj.reason : undefined,
              prompt: typeof handoffObj.prompt === 'string' ? handoffObj.prompt : undefined,
            };
          },
        });
      }
      const waiting = wallResolution
        ? wallResolution.outcome === 'needs-human'
        : uncertain || object(reply.handoff).mode === 'handed-off' || reply.code === 'consent-required' || (reply.signIn !== undefined && object(reply.signIn).needed === true);
      const status = waiting ? 'waiting' : reply.ok === true ? 'ok' : 'failed';
      // Do not copy form contents, page output, URLs with tokens, or credentials into graph evidence.
      const receipt = new StepLedger(context.stateRoot, parseWorldPolicy()).record({
        run: context.runId, actorId: context.nodeId, surface: 'cli', kind: 'act',
        action: actionName, tool: actTool.id, url: '', title: '', input: '', status,
        result: status === 'ok' ? 'Browser step completed.' : 'Inspect the browser and resume the step.',
        ms: Date.now() - started,
      });
      const evidence = {
        receipt,
        ...(typeof reply.body === 'string' ? { body: reply.body } : {}),
        ...(wallResolution?.outcome === 'needs-human'
          ? {
              reason: wallResolution.reason,
              personStep: wallResolution.personStep,
              handoff: wallResolution.handoff,
            }
          : {}),
      };
      return { ok: true, outcome: waiting ? 'needs-human' : status === 'ok' ? 'done' : 'failed', result: evidence, evidence };
    },
  };
  return registerGraphCapabilityProviderDeclaration(registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'web.browser@1', input: { type: 'object', required: ['action'], properties: { action: { type: 'string' }, args: { type: 'object' } } },
    output: { type: 'object' },
  }), provider);
}
