// SUBAGENT-SEVEN-VERBS-LIVE-EDGE-E3 — remember verb with no verified member session refuses explicitly, never silent PASS
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { graphSubagentDoor } from '../../../graph-runner/body-handler.js';
import { runSubagentVerb } from '../../../graph-runner/subagent-verb.js';
import { taRememberHandler } from '../../../graph-runner/ta-remember-handler.js';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../../graph-runner/verb-catalog.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function createScopedDoor() {
  return graphSubagentDoor(async (args, opts) => {
    const catalog = opts.buildChildToolCatalog!(opts.cwd!);
    if (catalog.workingDirectory !== opts.cwd || catalog.specs.length !== 1) {
      throw new Error('Unscoped verb catalog');
    }
    const toolName = catalog.specs[0]!.name;
    let called = false;
    const provider: LLMProvider = {
      name: 'fake',
      defaultModel: 'fake-model',
      available: () => true,
      async *chat() {},
      async *streamChat(_messages, options) {
        if (options?.tools?.length !== 1 || options.tools[0]?.name !== toolName) {
          throw new Error('Implicit tools escaped capability scope');
        }
        if (!called) {
          called = true;
          yield { type: 'tool_call', id: 'remember-call', name: toolName, args: {} } as LLMStreamEvent;
        } else {
          yield { type: 'text', delta: 'Completed the requested unit.' };
        }
      },
    };
    return dispatchAgent(args, { ...opts, provider });
  }, { available: () => false } as any, {}, () => 0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-SEVEN-VERBS-LIVE-EDGE-E3',
    title: 'remember verb with no verified member session refuses explicitly, never silent PASS',
    async run(ctx) {
      const catalog = shippedVerbCatalog().catalog;
      if (!catalog) return simWorldFailure('Missing shipped verb catalog', 'shippedVerbCatalog().catalog present');
      const unit = standaloneVerbUnit(catalog, 'remember');
      if (!unit) return simWorldFailure('Missing remember unit', 'standaloneVerbUnit(catalog, "remember") present');

      const noMemberRoot = join(ctx.universeRoot, 'no-member');
      const noMemberWorkdir = join(noMemberRoot, 'workdir');
      const verifiedRoot = join(ctx.universeRoot, 'verified-member');
      const verifiedWorkdir = join(verifiedRoot, 'workdir');
      mkdirSync(noMemberWorkdir, { recursive: true });
      mkdirSync(verifiedWorkdir, { recursive: true });

      const door = createScopedDoor();
      const input = {
        ask: 'Persist a note without a verified member session.',
        context: { write: [{ key: 'e3-key', text: 'must not persist without member session' }] },
        prior: { ready: true },
      };

      try {
        const unauthRun = await runSubagentVerb({
          unit,
          catalog,
          input,
          root: noMemberRoot,
          workdir: noMemberWorkdir,
          session: 'e3-no-member',
          timeoutMs: 30_000,
          door,
          deps: {
            root: noMemberRoot,
            inProcessHandlers: { 'ta-remember': taRememberHandler },
          },
        });

        const unauthReceiptPaths = [...new Bun.Glob('**/verb.remember.json').scanSync(noMemberRoot)];
        if (unauthReceiptPaths.length !== 1) {
          return simWorldFailure(`Expected 1 receipt for unauthenticated run, got ${unauthReceiptPaths.length}`, 'exactly 1 persisted verb.remember.json receipt');
        }
        const unauthReceipt = JSON.parse(readFileSync(join(noMemberRoot, unauthReceiptPaths[0]!), 'utf8')) as {
          ended?: string;
          reason?: string | null;
        };

        if (unauthRun.status === 'done' || unauthRun.path.at(-1) === 'done') {
          return simWorldFailure('Unauthenticated remember silently passed', 'run.status !== done and terminal !== done');
        }
        if (unauthReceipt.ended !== 'error') {
          return simWorldFailure(`Expected receipt ended=error, got ${String(unauthReceipt.ended)}`, 'receipt.ended === "error"');
        }
        if (!String(unauthReceipt.reason ?? '').includes('Remember requires a verified member session')) {
          return simWorldFailure(`Expected explicit member-session refusal, got: ${String(unauthReceipt.reason)}`, 'reason contains "Remember requires a verified member session"');
        }

        const authRun = await runSubagentVerb({
          unit,
          catalog,
          input,
          root: verifiedRoot,
          workdir: verifiedWorkdir,
          session: 'e3-verified-member',
          timeoutMs: 30_000,
          door,
          deps: {
            root: verifiedRoot,
            memoryIdentity: { memberId: 'synthetic-member', universe: 'test', provenance: 'sim' },
            inProcessHandlers: { 'ta-remember': taRememberHandler },
          },
        });

        const authReceiptPaths = [...new Bun.Glob('**/verb.remember.json').scanSync(verifiedRoot)];
        if (authReceiptPaths.length !== 1) {
          return simWorldFailure(`Expected 1 receipt for authenticated run, got ${authReceiptPaths.length}`, 'exactly 1 persisted verb.remember.json receipt');
        }
        const authReceipt = JSON.parse(readFileSync(join(verifiedRoot, authReceiptPaths[0]!), 'utf8')) as {
          ended?: string;
        };

        if (authRun.status !== 'done' || authRun.path.at(-1) !== 'done' || authReceipt.ended !== 'ok') {
          return simWorldFailure(`Verified member remember failed: status=${authRun.status} ended=${String(authReceipt.ended)}`, 'status === "done" and receipt.ended === "ok"');
        }

        ctx.recorder.event('subagent.remember.edge_e3', {
          unauthStatus: unauthRun.status,
          unauthEnded: unauthReceipt.ended,
          unauthReason: unauthReceipt.reason,
          authStatus: authRun.status,
          authEnded: authReceipt.ended,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
        return { ok: true };
      } catch (err) {
        return simWorldFailure(String(err), 'Explicit refusal when no verified member session is present');
      } finally {
        resetElanousConfigDir();
      }
    },
  },
];
