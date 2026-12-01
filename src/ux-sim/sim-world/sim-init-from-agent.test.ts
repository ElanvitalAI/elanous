import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_LOOP_AGENTS_DIR,
  generateAgentSimInit,
  listShippedLoopAgents,
  writeAgentSimInitFiles,
} from './sim-init-from-agent.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-INIT-FROM-AGENT auto-scaffolding from agent.yaml', () => {
  test('generates KPI-breach, action, and approval-gate skeletons for every shipped loop agent', () => {
    const agents = listShippedLoopAgents(DEFAULT_LOOP_AGENTS_DIR);
    expect(agents.includes('guardian')).toBe(true);
    expect(agents.includes('tc-super-agent')).toBe(true);

    for (const agent of agents) {
      const plan = generateAgentSimInit(agent);
      expect(plan.ok).toBe(true);
      if (!plan.ok) continue;
      expect(plan.agentId).toBe(agent);
      expect(plan.kpiCount).not.toBe(0);
      expect(plan.actionCount).not.toBe(0);
      expect(plan.scenarios.some((s) => s.kind === 'kpi-breach')).toBe(true);
      expect(plan.scenarios.some((s) => s.kind === 'action')).toBe(true);
      expect(plan.packYaml).toContain(plan.scenarios[0]!.id);
      expect(plan.scaffoldTs).toContain('export const simWorldScenarios');
    }
  });

  test('writes runnable scaffold TS, pack YAML, and expect JSON files and fails closed on missing agent', () => {
    const plan = generateAgentSimInit('tc-super-agent');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.scenarios.some((s) => s.kind === 'approval-gate')).toBe(true);

    const outDir = mkdtempSync(join(tmpdir(), 'sim-init-out-'));
    temps.push(outDir);
    const written = writeAgentSimInitFiles(plan, outDir);
    expect(existsSync(written.scaffoldPath)).toBe(true);
    expect(existsSync(written.packPath)).toBe(true);
    expect(existsSync(written.expectPath)).toBe(true);
    const expectData = JSON.parse(readFileSync(written.expectPath, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(Object.keys(expectData.entries).length).toBe(plan.scenarios.length);

    const missing = generateAgentSimInit('non-existent-agent-xyz');
    expect(missing.ok).toBe(false);
  });
});
