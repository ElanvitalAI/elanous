// CORE-FINDINGS-RTCU — Verify browser execution mode on output card and PC file-context PowerShell execution.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createScreenChatGate } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import type { CarrierSh, PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { renderOutputCard, runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { confirmReversibleScript, executeVerifiedScriptOnPc, runReversibleScript } from '../../../rtcu/reversible-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-RTCU',
    title: 'Verify browser execution mode on output card and PC file-context PowerShell execution',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'core-findings-rtcu-'));
      try {
        // C1: RTCU-LAYER-BADGE-ON-CARD — browser provider propagates its execution mode to the output card.
        const { createElement } = requirePwa('react');
        const { renderToStaticMarkup } = requirePwa('react-dom/server');
        const { OutputCardView } = await import(new URL('../../../../apps/pwa/src/components/chat/blocks/OutputCardView.tsx', import.meta.url).href);

        for (const hostMode of [undefined, 'background', 'dry-run'] as const) {
          const calls: string[] = [];
          const provider = createComputerUseProvider({
            ...(hostMode ? { mode: hostMode } : {}),
            recipe: {
              name: 'mode-fixture',
              description: 'Browser mode propagation fixture',
              requiredStateKeys: [],
              questions: {},
              steps: [
                { layer: 'dom', target: { 'data-el': 'save' } },
                { layer: 'screen', target: 'confirm' },
              ],
            },
            click: async target => { calls.push(`click:${target}`); return 'clicked'; },
            screen: async target => { calls.push(`screen:${target}`); return 'done'; },
          });
          const gate = createScreenChatGate({
            consent: { granted: () => true, grant() {} },
            providers: { screen: 'fixture screen', voice: 'fixture voice' },
            ask: async () => true,
            confirm: async () => true,
            emit() {},
            run: (instruction, control) => runOutputFirstCard(
              instruction,
              { graph: 'core-findings', run: `${ctx.seed}-${hostMode ?? 'default'}`, node: 'hand' },
              {
                ...control,
                focus: { current: () => 'document' },
                provider: context => provider({ ...context, input: { recipe: 'mode-fixture' } }),
              },
            ),
          });
          const submitted = await gate.submit({ text: ':screen Notes: save the document', via: 'text' });
          assert.equal(submitted.state, 'card');
          if (submitted.state !== 'card') throw new Error('Expected card state');
          const expectedMode = hostMode ?? 'drive';
          assert.equal(submitted.card.status, 'done');
          assert.deepEqual(calls, ['click:save', 'screen:confirm']);
          assert.deepEqual(submitted.card.evidence.layerCounts, { api: 0, dom: 1, a11y: 0, screen: 1 });
          assert.equal(submitted.card.evidence.mode, expectedMode);
          const rendered = renderOutputCard(submitted.card);
          const html: string = renderToStaticMarkup(createElement(OutputCardView, { card: submitted.card }));
          assert.ok(rendered.includes(` · ${expectedMode}`));
          assert.ok(html.includes(` · ${expectedMode}`));
          if (expectedMode !== 'dry-run') {
            assert.ok(!rendered.includes(' · dry-run'));
            assert.ok(!html.includes(' · dry-run'));
            assert.ok(!submitted.card.result.includes('preview; no screen input'));
          } else {
            assert.ok(submitted.card.result.includes('preview; no screen input'));
          }
          ctx.recorder.event('rtcu.browser-mode', { seed: ctx.seed, hostMode: hostMode ?? 'omitted', cardMode: submitted.card.evidence.mode });
        }

        // C2: RTCU-REVERSIBLE-COMPUTER-NEXT — PC executes verified PowerShell content in file context ($PSScriptRoot / $PSCommandPath).
        const policy = runnerPolicy();
        const ledgerPath = resourceLedgerPath(root);
        const vmHost = `sim-win-host-${ctx.seed}`;
        const wr = writeHost({
          op: 'add',
          host: vmHost,
          health: 'ready',
          by: 'GUARDIAN',
          reason: 'core-findings-rtcu sim',
          kind: 'host',
          addTags: ['experiment:allowed', 'os:windows', `${policy.prl.vm_tag}:win11`, `${policy.prl.snapshot_tag}:clean`],
        }, { ledgerPath });
        assert.equal(wr.result, 'applied');

        const psScript = '$here = $PSScriptRoot; $me = $PSCommandPath; if (-not $here -or -not $me) { throw "missing file context" }; Write-Output "$here|$me"';
        let vmSawTaskFile = false;
        const connect = (): { run: PrlRun; sh: CarrierSh } => ({
          run: args => {
            const [verb] = args;
            if (verb === 'list') return { status: 0, stdout: 'ID: {11111111-1111-1111-1111-111111111111}\n' };
            if (verb === 'status') return { status: 0, stdout: 'VM win11 exist suspended\n' };
            if (verb === 'snapshot-list') {
              return { status: 0, stdout: JSON.stringify({ '{22222222-2222-2222-2222-222222222222}': { name: 'clean' } }) };
            }
            if (verb === 'exec') {
              const cmd = args.join(' ');
              if (cmd.includes('Test-Path')) return { status: 0, stdout: 'isolated\n' };
              if (cmd.includes('task.ps1') && cmd.includes(':ok')) {
                const match = cmd.match(/'([0-9a-f-]{36}):ok'/i);
                vmSawTaskFile = true;
                return { status: 0, stdout: match ? `${match[1]}:ok\n` : '' };
              }
              return { status: 0, stdout: 'ready\n' };
            }
            return { status: 0, stdout: '' };
          },
          sh: script => {
            if (script.includes('mkdir')) return { status: 0, stdout: 'got\n' };
            return { status: 0, stdout: '' };
          },
        });

        const vmCard = await runReversibleScript('config-change', psScript, { ledgerPath, connect });
        assert.equal(vmCard.status, 'done');
        assert.equal(vmSawTaskFile, true);
        assert.ok(vmCard.receipt?.sha256);

        let pcScriptPath: string | undefined;
        let pcFileContent: string | undefined;
        let pcSawFileContext = false;
        const fakePcSpawn = (_cmd: string, args: readonly string[]) => {
          const encodedIdx = args.indexOf('-EncodedCommand');
          const encoded = encodedIdx >= 0 ? args[encodedIdx + 1] : undefined;
          const decoded = encoded ? Buffer.from(encoded, 'base64').toString('utf16le') : '';
          // Must invoke a .ps1 file path (file context), never an inline script block `& { ... }`.
          const fileMatch = decoded.match(/&\s+'([^']+\.ps1)'/);
          if (fileMatch && !decoded.includes('& {')) {
            pcScriptPath = fileMatch[1]!.replace(/''/g, "'");
            if (existsSync(pcScriptPath)) {
              pcFileContent = readFileSync(pcScriptPath, 'utf8');
              pcSawFileContext = pcFileContent === `\uFEFF${psScript}`;
            }
          }
          return { status: pcSawFileContext ? 0 : 1 };
        };

        const pcOutcome = await confirmReversibleScript(vmCard, psScript, {
          confirm: async () => true,
          execute: async body => executeVerifiedScriptOnPc(body, { spawn: fakePcSpawn }),
        });
        assert.equal(pcOutcome.applied, true);
        assert.equal(pcSawFileContext, true);
        assert.ok(pcScriptPath && pcScriptPath.endsWith('task.ps1'));
        assert.equal(existsSync(dirname(pcScriptPath!)), false);
        ctx.recorder.event('rtcu.pc-file-context', { seed: ctx.seed, applied: pcOutcome.applied, fileContext: pcSawFileContext });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 6, costUsd: 0, timeMs: 10 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('CORE-FINDINGS-RTCU failed', String(error));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
