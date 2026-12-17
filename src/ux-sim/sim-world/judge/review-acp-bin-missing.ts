import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getAcpBackend } from '../../../acp/backend-registry.js';
import { AcpAgent } from '../../../acp/client.js';
import { makeAcpReviewLLM } from '../../../agent-substrate/acp-reviewer.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config/reader.js';
import type { SimWorldScenario } from '../types.js';

export async function exerciseClaudeReviewUpgrade(root: string) {
  const home = join(root, 'home');
  const launcher = join(home, '.local/bin/claude');
  const versions = join(home, '.local/share/claude/versions');
  const install = join(root, 'current-eln');
  const command = 'sim-claude-agent-acp';
  const adapter = join(install, 'node_modules/.bin', command);
  const oldAdapter = join(root, 'eln-0.3.27/node_modules/.bin/claude-agent-acp');
  mkdirSync(dirname(launcher), { recursive: true });
  mkdirSync(versions, { recursive: true });
  mkdirSync(dirname(adapter), { recursive: true });
  mkdirSync(dirname(oldAdapter), { recursive: true });
  writeFileSync(oldAdapter, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const oldClaude = join(versions, '2.1.325');
  const currentClaude = join(versions, '2.1.341');
  writeFileSync(oldClaude, '#!/bin/sh\nprintf "%s\\n" "2.1.325"\n', { mode: 0o755 });
  writeFileSync(currentClaude, '#!/bin/sh\nprintf "%s\\n" "2.1.341"\n', { mode: 0o755 });
  symlinkSync(oldClaude, launcher);
  const peer = join(install, 'adapter.mjs');
  writeFileSync(peer, `
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
const send = (frame) => console.log(JSON.stringify({ jsonrpc: '2.0', ...frame }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (method === 'session/new') {
    send({ id, result: { sessionId: 'review' } });
  } else if (method === 'session/prompt') {
    const version = execFileSync(process.env.CLAUDE_CODE_EXECUTABLE, ['--version'], { encoding: 'utf8' }).trim();
    send({ method: 'session/update', params: { sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'current adapter / ' + version } } } });
    send({ id, result: { stopReason: 'end_turn' } });
  }
}
`, { mode: 0o755 });
  symlinkSync(peer, adapter);
  const config = getUserConfig();
  const review = makeAcpReviewLLM({
    backend: 'claude', cwd: install, timeoutMs: 3_000,
    createAgent: opts => new AcpAgent({ ...opts, packageRoot: install }),
    backendSpec: { ...getAcpBackend('claude'), command, extraBinCandidates: [] },
    env: { HOME: home, PATH: '', CLAUDE_CODE_EXECUTABLE: oldClaude },
  });
  const run = () => runWithUserConfigSnapshot({
    ...config, acp: { ...config.acp, binaryPaths: { claude: oldAdapter } },
  }, () => review('Review this synthetic change.'));
  const before = await run();
  rmSync(launcher);
  symlinkSync(currentClaude, launcher);
  rmSync(oldClaude);
  rmSync(oldAdapter);
  const after = await run();
  rmSync(adapter);
  const missing = await run().then(() => '', (error: Error) => error.message);
  return { before, after, missing };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ACP-BIN-MISSING',
  title: 'Claude ACP review follows the current install and names missing executables',
  async run(ctx) {
    const launch = await exerciseClaudeReviewUpgrade(ctx.universeRoot);
    const now = new Date('2026-12-12T00:00:00Z');
    const pr = 46006;
    const head = 'a'.repeat(40);
    const io = { store: fileReviewLedgerStore(ctx.universeRoot), policy: loadReviewStagePolicy().policy! };
    requestReview(io, { pr, head, actor: 'SIM', via: 'review-loop' }, now);
    recordReviewResult(io, {
      pr, head, actor: 'SIM', via: 'review-loop', reviewer: 'claude-acp', reviewed: false,
      verdict: null, failed: true, failureReason: launch.missing,
    }, now);
    const policy = { ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 1 } };
    const decision = decideReviewer({ pr, policy, signals: {
      codexLevel: null, claude: { account: 'default', home: null, looked: [], unmeasured: false },
      grokUsable: false, weeklyUsableAt: () => false, geminiBlocked: null, failing: liveReviewFailureBlocks(ctx.universeRoot, policy, now.getTime()),
    } });
    const block = decision.blocked['claude-acp'];
    ctx.recorder.event('claude-acp.review-launch', { ...launch, block, reviewer: decision.reviewer });
    const upgraded = launch.before === 'current adapter / 2.1.325' && launch.after === 'current adapter / 2.1.341';
    const refused = launch.missing.startsWith('reviewer-bin-missing:') && block === 'reviewer-bin-missing'
      && decision.primary === 'claude-acp' && decision.reviewer === 'gemini-acp';
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: Number(upgraded) + Number(refused) });
    return upgraded && refused ? { ok: true } : { ok: false, diff: 'Expected the current CLI and adapter, then a named mix block after removing the adapter' };
  },
}];
