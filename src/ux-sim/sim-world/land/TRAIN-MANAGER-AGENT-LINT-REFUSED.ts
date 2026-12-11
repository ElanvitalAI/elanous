import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { lintRefusedKey, openLintRefusals, runAgentLintGate } from '../../../loop-agent/v3/agent-lint-gate.js';
import { genGoalYaml } from '../../../loop-agent/v3/card-gen.js';
import { lintSupervisor, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { readIncidents } from '../../../kit/incident/index.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const AGENT = 'train-manager';
const T0 = Date.parse('2026-12-11T06:00:00.000Z');
const MIN = 60_000;

const seedTrainManagerRepo = (graphs: string): void => {
  cpSync(join(REPO, 'graphs', 'loop-agents', AGENT), join(graphs, 'loop-agents', AGENT), { recursive: true });
  mkdirSync(join(graphs, 'policies'), { recursive: true });
  cpSync(join(REPO, 'graphs', 'policies', 'agent-lint-gate.yaml'), join(graphs, 'policies', 'agent-lint-gate.yaml'));
  writeFileSync(join(graphs, 'policies', 'unrelated.yaml'), 'schema: 1\nvalue: 1\n');
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-MANAGER-AGENT-LINT-REFUSED',
    title: 'train-manager goal.yaml is in parity with agent.yaml, passes the #45350 lint gate, and runs clean without lint-refused incidents',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
      const fail = (reason: string, diff: string) => ({ ok: false as const, reason, diff });

      // 1. Shipped train-manager package parity check
      const shippedLint = lintSupervisor(AGENT, join(REPO, 'graphs', 'loop-agents'), { parity: true, overlayPath: false });
      ctx.recorder.event('land.train-manager.shipped-lint', { ok: shippedLint.ok, errors: shippedLint.errors });
      if (!shippedLint.ok || shippedLint.errors.length > 0) {
        return fail('shipped train-manager failed parity lint', JSON.stringify(shippedLint.errors));
      }

      // 2. Pregate gate: drift fails RED, regeneration restores GREEN, outside-scope inputs match main
      const repo = join(root, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (...a: string[]) => execFileSync('git', a, {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'sim',
          GIT_AUTHOR_EMAIL: 'sim@invalid',
          GIT_COMMITTER_NAME: 'sim',
          GIT_COMMITTER_EMAIL: 'sim@invalid',
        },
      });
      git('init', '-q', '-b', 'main');
      seedTrainManagerRepo(join(repo, 'graphs'));
      writeFileSync(join(repo, 'README.md'), 'sim\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'base');

      const gate = (branch: string, change: () => void): { rc: number; lines: string[] } => {
        git('checkout', '-q', '-B', branch, 'main');
        change();
        git('add', '-A');
        git('commit', '-q', '-m', branch);
        const lines: string[] = [];
        const rc = runAgentLintGate({ cwd: repo, base: 'main', log: l => lines.push(l) });
        git('checkout', '-q', 'main');
        return { rc, lines };
      };

      const goalPath = join(repo, 'graphs', 'loop-agents', AGENT, 'goal.yaml');
      const drifted = gate('pr-goal-drift', () => {
        const text = readFileSync(goalPath, 'utf8');
        if (!text.includes('receipt_rehome_per_tick_max: 16')) throw new Error('missing receipt_rehome_per_tick_max: 16');
        writeFileSync(goalPath, text.replace('receipt_rehome_per_tick_max: 16', 'receipt_rehome_per_tick_max: 4'));
      });
      const regenerated = (() => {
        git('checkout', '-q', '-B', 'drifted-base', 'main');
        const text = readFileSync(goalPath, 'utf8');
        writeFileSync(goalPath, text.replace('receipt_rehome_per_tick_max: 16', 'receipt_rehome_per_tick_max: 4'));
        git('add', '-A');
        git('commit', '-q', '-m', 'drifted-base');
        git('checkout', '-q', '-B', 'pr-goal-regenerated', 'drifted-base');
        const compiled = lintSupervisor(AGENT, join(repo, 'graphs', 'loop-agents'), { parity: false, overlayPath: false }).compiled;
        const gen = compiled ? genGoalYaml(compiled) : null;
        if (!gen) throw new Error('genGoalYaml returned null');
        writeFileSync(goalPath, gen);
        git('add', '-A');
        git('commit', '-q', '-m', 'pr-goal-regenerated');
        const lines: string[] = [];
        const rc = runAgentLintGate({ cwd: repo, base: 'drifted-base', log: l => lines.push(l) });
        git('checkout', '-q', 'main');
        return { rc, lines };
      })();
      const outside = gate('pr-outside-unwatched', () => {
        writeFileSync(join(repo, 'README.md'), 'outside change\n');
      });

      ctx.recorder.event('land.train-manager.pregate', {
        drifted: drifted.rc,
        regenerated: regenerated.rc,
        outside: outside.rc,
      });
      if (drifted.rc !== 1 || !drifted.lines.some(l => l.includes('goal.yaml drift'))) {
        return fail('pregate: drifted train-manager goal.yaml did not fail RED', JSON.stringify(drifted));
      }
      if (regenerated.rc !== 0) {
        return fail('pregate: regenerated train-manager goal.yaml did not pass GREEN', JSON.stringify(regenerated));
      }
      if (outside.rc !== 0) {
        return fail('pregate: unwatched change did not preserve main behavior', JSON.stringify(outside));
      }

      // 3. Runtime tick in isolated config/state dir: clean package raises no agent-yaml-refused incident
      const stateRoot = join(root, 'state');
      const cards = join(root, 'runtime', 'graphs', 'loop-agents');
      seedTrainManagerRepo(join(root, 'runtime', 'graphs'));
      const incidents = liveIncidentIo(stateRoot, () => 1);
      if (!incidents) return fail('runtime: incident policy unreadable', 'liveIncidentIo null');
      const card = loadCard(AGENT, cards);
      const body: AgentBody = { observe: () => ({ kpi: null, subjects: [], facts: [] }), plan: () => [], actions: {} };
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, AGENT, card.supervisor), post: () => 1, beat: () => {}, incidents };

      await supervisorTick(card, body, ports, new Date(T0), cards);
      await supervisorTick(card, body, ports, new Date(T0 + 5 * MIN), cards);

      const openRefusalIncidents = readIncidents(incidents).filter(i => i.key === lintRefusedKey(AGENT) && i.state !== 'resolved');
      const openRefusalMap = openLintRefusals(incidents);
      ctx.recorder.event('land.train-manager.runtime', {
        openIncidents: openRefusalIncidents.length,
        refusalMapSize: openRefusalMap.size,
      });
      if (openRefusalIncidents.length !== 0 || openRefusalMap.has(AGENT)) {
        return fail('runtime: clean train-manager raised lint-refused incident', JSON.stringify(openRefusalIncidents));
      }

      return { ok: true };
    },
  },
];
