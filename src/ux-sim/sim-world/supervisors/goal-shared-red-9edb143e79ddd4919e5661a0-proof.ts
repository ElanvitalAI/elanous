import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runRelayMissionShell } from '../../../agent-mission/hq-relay-mission.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { relayTryLoop } from '../../../llm/brain-relay/cli.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/RELAY-AGY-NO-TOOL-CALL.yaml', import.meta.url), 'utf8')).fixture as {
  peer: string; url: string; token: string; command: string; output: string; plainPrompt: string; plainAnswer: string; marker: string; mcpCallShape: string; fixturePath: string;
  startProbeMs: number; sessionOpenMs: number; toolTimeoutMs: number; turnTimeoutSec: number; toolResultWaitSec: number;
  queueWaitSec: number; maxSessions: number; maxTurns: number; memoryBytes: number; rssMb: number;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-9EDB143E79DDD4919E5661A0-PROOF',
  title: 'HQ relay repairs unnamed no-tool failure without disturbing unrelated changes',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot, 'flag');
    const unrelated = join(ctx.universeRoot, 'unrelated-pull-request-change.txt');
    const unrelatedText = 'unrelated pull request changes remain intact\n';
    writeFileSync(unrelated, unrelatedText);
    const profile = { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'fake-acp-llm', label: 'synthetic ACP', command: process.execPath, args: [resolve(fixture.fixturePath)], npmPackage: '', npmVersion: '', transport: 'acp' as const }) };
    const pool = new AcpLlmPool(profile, {
      cwd: ctx.universeRoot,
      policy: { ...defaultPoolPolicy(fixture.memoryBytes), startProbeMs: fixture.startProbeMs, sessionOpenMs: fixture.sessionOpenMs },
      env: { FAKE_ACP_LLM_MCP_CALL_SHAPE: fixture.mcpCallShape, FAKE_ACP_LLM_RELAY_COMMAND: fixture.command },
      readRssMb: async () => fixture.rssMb,
    });
    const upstream = makeAcpLlmProvider('agy', { pool, installed: () => true });
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy'], queueWaitSec: fixture.queueWaitSec, turnTimeoutSec: fixture.turnTimeoutSec, toolResultWaitSec: fixture.toolResultWaitSec,
      backends: { agy: { id: 'agy', route: 'agy', payer: 'agy', maxSessions: fixture.maxSessions, enabled: true } } };
    const audit: unknown[] = [];
    const relay = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => fixture.token,
      tailnetPeer: () => fixture.peer, refOf: () => ({ ref: 'agy', provider: 'agy' }), provider: () => upstream, endSession: () => 0, record: row => audit.push(row) });
    const fetchRelay = (async (input: string | URL | Request, init?: RequestInit) => relay.handle(new Request(String(input), init))) as typeof fetch;
    const provider = makeHqRelayProvider('agy', { url: () => fixture.url, token: () => fixture.token, capsuleBase: () => 'scene', fetch: fetchRelay, fallback: async () => null });
    try {
      const commands: string[] = [];
      const repaired = await relayTryLoop(provider, fixture.marker, ctx.universeRoot, async command => {
        commands.push(command);
        return runRelayMissionShell(command, { cwd: ctx.universeRoot, env: {}, timeoutMs: fixture.toolTimeoutMs });
      }, fixture.maxTurns, `scene-${ctx.seed}`, true);
      const c1 = repaired.ok && commands.length === 1 && commands[0] === fixture.command && repaired.answer === fixture.output;

      const unchanged = readFileSync(unrelated, 'utf8') === unrelatedText;
      const afterRepair = await relayTryLoop(provider, fixture.plainPrompt, ctx.universeRoot, () => { throw new Error('unexpected tool'); }, fixture.maxTurns, `plain-${ctx.seed}`);
      const u1 = !afterRepair.ok && afterRepair.error === 'no tool ran on this host' && afterRepair.toolRuns.length === 0 && afterRepair.answer === fixture.plainAnswer;
      const checks = { c1, e1: unchanged, u1 };
      ctx.recorder.event('shared-red.checked', { checks, commands, auditCount: audit.length });
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, repaired, afterRepair, unchanged }) };
    } finally {
      await pool.dispose();
      if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
    }
  },
}];
