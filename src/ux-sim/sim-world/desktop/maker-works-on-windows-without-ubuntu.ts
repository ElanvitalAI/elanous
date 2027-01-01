// Partial evidence: portable handoff names are refused, not evidence of a Windows job.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { plainDraft } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { join } from 'node:path';
import { loadHeteroBodyContract, writeHandoffManifest } from '../../../kit/hetero-body/contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAKER-WORKS-ON-WINDOWS-WITHOUT-UBUNTU',
  title: 'Refuse unsafe cross-platform handoff names',
  async run(ctx) {
    const sourceDir = join(ctx.universeRoot, 'maker');
    mkdirSync(sourceDir, { recursive: true });
    const contract = loadHeteroBodyContract();
    for (const name of ['C:report.md', 'report.md:stream', 'out\\report.md']) {
      if (process.platform !== 'win32') writeFileSync(join(sourceDir, name), 'unsafe');
      const result = writeHandoffManifest(contract, {
        artifactsDir: join(ctx.universeRoot, 'artifacts'), node: 'make', body: 'codex', sourceDir, files: [name], partial: true,
      });
      if (result.ok || !result.refusals[0]?.includes('outside the handoff root')) {
        return simWorldFailure(`unsafe name accepted: ${name}`, 'unsafe handoff name');
      }
    }
    // Exercise the real maker door while an outside actor removes its artifacts folder.
    const work = join(ctx.universeRoot, 'draft-work'), artifacts = join(ctx.universeRoot, 'draft-artifacts');
    mkdirSync(work); mkdirSync(artifacts);
    let refused = false;
    try {
      const result = await plainDraft({ graphId: ctx.scenarioId, runId: String(ctx.seed), nodeId: ctx.scenarioId,
        input: { context: { workdir: work, artifacts } }, outputs: {} }, 'Write a document', {
        brain: async (_prompt, cwd) => {
          writeFileSync(join(cwd, 'report.md'), 'draft');
          rmSync(artifacts, { recursive: true });
          return { ok: true, reply: 'done' };
        },
      });
      refused = result.outcome !== 'done';
    } catch { refused = true; }
    if (!refused) return simWorldFailure('lost artifacts folder treated as empty', 'snapshot uncertainty accepted');
    // Enter the real agent CLI; only its outside brain is replaced. A suppressed
    // final delta must not erase the settled answer after a tool call.
    const script = `
      const { runChatTurnCli } = await import('./src/cli/agent-cli.ts');
      await runChatTurnCli({ cfg: { llm: { provider: 'auto', model: '' }, chat: { toolDeny: [] } },
        userText: 'Create a document', explicitSessionId: undefined, reuseActive: false, forceNew: true, json: true,
        runTurn: async ({ onDelta, onToolCall }) => {
          onDelta('Preparing.'); onToolCall({ id: 'w1', name: 'Write', args: {} });
          return { text: 'Document complete.', provider: 'fake', model: 'fake' };
        } });`;
    const child = spawnSync(process.execPath, ['-e', script], {
      cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, HOME: ctx.universeRoot,
        ELANOUS_STATE_DIR: join(ctx.universeRoot, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_SESSION_ROOT: join(ctx.universeRoot, 'sessions') },
    });
    let output: { reply?: unknown; incomplete?: unknown };
    try { output = JSON.parse(child.stdout.trim().split('\n').at(-1) ?? ''); }
    catch { return simWorldFailure('agent CLI did not emit JSON', 'missing agent reply'); }
    if (child.status !== 0 || output.reply !== 'Document complete.' || output.incomplete !== false) {
      return simWorldFailure('settled second answer lost after tool call', 'missing agent reply');
    }
    return { ok: true };
  },
}];
