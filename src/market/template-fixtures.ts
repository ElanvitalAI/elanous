import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateSchemaSampleGraphYaml } from '../graph-v2/schema.js';

/** Real, validator-clean template bundles for tests and sim scenes (graph from the v2 schema generator, agent from the shipped mission Elan). */
const MISSION_DIR = resolve(import.meta.dir, '../../graphs/loop-agents/_templates/mission');

export function templateGraphYaml(id: string): string {
  return generateSchemaSampleGraphYaml({ id, layer: 'flow', nodeType: 'gate', cap: 'L0' });
}

export function templateLayoutYaml(id: string): string {
  return ['apiVersion: elanous.dev/graph-layout/v1', `graph: ${id}`, 'nodes:', '  done: { x: 40, y: 160 }', ''].join('\n');
}

export function templateAgentYaml(provider?: string): string {
  const base = readFileSync(join(MISSION_DIR, 'agent.yaml'), 'utf8');
  return provider ? base.replace('    kits: [kpi]\n', `    kits: [kpi]\n    providers: [${provider}]\n`) : base;
}

export function writeTemplateDir(dir: string, input: { id: string; provider?: string; agentYaml?: string; graphYaml?: string }): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graph.yaml'), input.graphYaml ?? templateGraphYaml(input.id));
  writeFileSync(join(dir, 'graph.layout.yaml'), templateLayoutYaml(input.id));
  writeFileSync(join(dir, 'agent.yaml'), input.agentYaml ?? templateAgentYaml(input.provider));
  for (const sibling of ['soul.md', 'knowhow.md', 'pack.yaml']) writeFileSync(join(dir, sibling), readFileSync(join(MISSION_DIR, sibling), 'utf8'));
}
