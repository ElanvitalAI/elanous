// W2: a Weave web step calls the same policy-selected tool as MCP.
// Observe: StepLedger receipt + node evidence. Judge: browser_act result, never page text.
// Repair: failed/waiting outcomes stop the success edge; the receipt carries the handoff.
import { BROWSER_CONTRACT_RUNTIMES } from '../../tool-runtime/browser-contract-runtimes.js';
import { validateAndNormalizeToolArgs, type CodexStrictValidatePolicy } from '../../tool-runtime/codex-strict-arg-validate.js';
import validation from '../../../graphs/policies/codex-tools-strict-arg-validate.yaml';
import { StepLedger } from '../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../browser-world/policy.js';
import { fileBrowserProfileBooks, withBrowserProfile, type BrowserPort } from '../../graph-v2/browser-profile-port.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityProviderDeclaration } from '../capabilities.js';

const tool = BROWSER_CONTRACT_RUNTIMES.find(runtime => runtime.id === 'browser_act')!;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function createBrowserVerbRegistry() {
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
      const checked = validateAndNormalizeToolArgs(tool.spec, args, validation as CodexStrictValidatePolicy);
      if (!checked.ok || !checked.normalizedArgs) {
        return { ok: true, outcome: 'failed', result: { code: 'bad-request' } };
      }
      context.signal?.throwIfAborted();
      const started = Date.now();
      let uncertain = false;
      const reply = object(await tool.run(checked.normalizedArgs, { surface: 'mcp',
        ...(context.verifiedOwnerId ? { verifiedOwner: { id: context.verifiedOwnerId } } : {})
      }).catch(() => { uncertain = true; return { ok: false }; }));
      const handoff = object(reply.handoff);
      const waiting = uncertain || handoff.mode === 'handed-off' || reply.code === 'consent-required' || reply.signIn !== undefined && object(reply.signIn).needed === true;
      const status = waiting ? 'waiting' : reply.ok === true ? 'ok' : 'failed';
      // Do not copy form contents, page output, URLs with tokens, or credentials into graph evidence.
      const receipt = new StepLedger(context.stateRoot, parseWorldPolicy()).record({
        run: context.runId, actorId: context.nodeId, surface: 'cli', kind: 'act',
        action: String(input.action), tool: tool.id, url: '', title: '', input: '', status,
        result: status === 'ok' ? 'Browser step completed.' : 'Inspect the browser and resume the step.',
        ms: Date.now() - started,
      });
      const evidence = { receipt, ...(typeof reply.body === 'string' ? { body: reply.body } : {}) };
      return { ok: true, outcome: waiting ? 'needs-human' : status === 'ok' ? 'done' : 'failed', result: evidence, evidence };
    },
  };
  return registerGraphCapabilityProviderDeclaration(registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: 'web.browser@1', input: { type: 'object', required: ['action'], properties: { action: { type: 'string' }, args: { type: 'object' } } },
    output: { type: 'object' },
  }), provider);
}
