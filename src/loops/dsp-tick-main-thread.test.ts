// DSP-TICK-FINISHES (0.4.25 P0 · 12-22 16:17~17:58): seven dsp-agent ticks — five killed mid-flight at the 600 s recipe cap
// (each losing the post-assignment step: the tick never read its watchdog numbers), the two that finished took 309~313 s.
// The body already declares tick_wall_budget_sec: 300 in agent.yaml, but nothing enforced it (MAIN-THREAD-PROTECTION §2:
// «러너가 읽지 않는다 — 몸 TS 가 읽어야만 효력»). The runner contract (src/graph-runner/main-thread.ts · train-manager
// precedent in this same recipes.yaml) is the one-line fix: the recipe declares main_thread so the runner ends the tick
// inside its budget (offloaded → ok edge → done) and the heavy tail keeps running as a sub-thread the next tick adopts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(import.meta.dir, '../..');
type Recipe = { command?: string; timeout_ms?: number; main_thread?: { budget_ms?: number; sub_timeout_ms?: number } };
const recipes = parseYaml(readFileSync(join(REPO_ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, Recipe>;
const agent = parseYaml(readFileSync(join(REPO_ROOT, 'graphs/loop-agents/dsp/agent.yaml'), 'utf8')) as {
  policies?: { tick_wall_budget_sec?: number };
};

describe('dsp-agent tick main-thread budget', () => {
  test('dsp-agent-tick declares main_thread so the runner ends the tick inside its budget', () => {
    const dsp = recipes['dsp-agent-tick'];
    expect(dsp?.command).toContain('loop agent dsp tick');
    expect(dsp?.main_thread?.budget_ms).toBe(300000);
    expect(dsp?.main_thread?.sub_timeout_ms).toBe(1800000);
    expect(dsp!.main_thread!.sub_timeout_ms!).toBeGreaterThanOrEqual(dsp!.main_thread!.budget_ms!);
    // the tick still fits the recipe cap (sub-thread life is separate from the main tick budget)
    expect(dsp!.timeout_ms!).toBeGreaterThanOrEqual(dsp!.main_thread!.budget_ms!);
  });

  test('the budget follows agent.yaml tick_wall_budget_sec — one value source, no literal drift', () => {
    expect(agent.policies?.tick_wall_budget_sec).toBe(300);
    expect(recipes['dsp-agent-tick']!.main_thread!.budget_ms).toBe(agent.policies!.tick_wall_budget_sec! * 1000);
    // peer parity: the same opt-in shape train-manager-agent-tick already ships
    const tm = recipes['train-manager-agent-tick'];
    expect(tm?.main_thread?.sub_timeout_ms).toBe(recipes['dsp-agent-tick']!.main_thread!.sub_timeout_ms);
  });
});
