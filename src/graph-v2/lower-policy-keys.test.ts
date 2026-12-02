import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertGraphManifestRecipeAllowed,
  assertGraphManifestSkillAllowed,
  assertGraphManifestTemplate,
  loadGraphManifestForFile,
  loadGraphPluginFromDir,
} from '../graph-runner/graph-manifest-loader.js';
import { loadGraphV2PolicyLowerConfig, lowerGraphV2 } from './lower.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeScratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('GRAPH-V2-LOWER-POLICY-KEYS', () => {
  test('loads declarative YAML policy schema config cleanly', () => {
    const cfg = loadGraphV2PolicyLowerConfig();
    expect(Number.isInteger(cfg.version)).toBe(true);
    expect(cfg.allowKeys.includes('skills')).toBe(true);
    expect(cfg.forbidKeys.includes('recipes')).toBe(true);
    expect(cfg.policyTypes.includes('enum')).toBe(true);
  });

  test('lowers v2 allow, forbid, and typed policy keys into a v1 GraphManifestDeclaration and enforces them via v1 enforcer', () => {
    const source = `apiVersion: elanous.dev/graph/v2
graph: { id: policy-keys-demo, version: 1.0.0, layer: flow, purpose: enforce v2 policy keys }
entry: collect
allow:
  recipes: [cmd:lint]
  skills: [demo/*]
  domainPacks: [core-pack]
  capabilities: [store]
  mcp: [docs-server]
  maxSideEffects: write
forbid:
  recipes: [vm-delete]
  skills: [demo/secret-dump]
  capabilities: [notify]
policy:
  hitl: [approve]
  forbid_recipes: [hq-repo-write]
  disclaimers: [demo-only]
  risk_mode:
    type: enum
    values: [low, medium, high]
    default: low
  retry_limit:
    type: int
    bounds: [1, 5]
    default: 2
observe:
  categories: [graph.policy]
nodes:
  - id: collect
    type: store
    requires: store.read@1
    with: { op: list, mode: '$policy.risk_mode' }
  - id: decide_step
    type: decide
    skill: demo/triage
  - id: approve
    type: hitl
    hitl:
      options:
        - { key: y, exit: approved }
        - { key: N, exit: rejected, default: true }
edges:
  - { from: collect, to: decide_step }
  - { from: decide_step, on: outcome, map: { done: approve, rework: decide_step, needs-human: approve, failed: failed } }
  - { from: approve, on: outcome, map: { approved: done, rejected: failed } }
terminal: [done, failed]
`;

    const lowered = lowerGraphV2(source, { label: 'policy-keys-demo.yaml' });
    expect(lowered.errors).toEqual([]);
    expect(lowered.template).toBeDefined();
    expect(lowered.manifest).toBeDefined();

    const manifest = lowered.manifest!;
    expect(manifest.graphId).toBe('policy-keys-demo');
    expect(manifest.allow).toEqual({
      recipes: ['cmd:lint'],
      skills: ['demo/*'],
      domainPacks: ['core-pack'],
      capabilities: ['store'],
      mcp: ['docs-server'],
      maxSideEffects: 'write',
    });
    expect(manifest.forbid).toEqual({
      recipes: ['vm-delete', 'hq-repo-write'],
      skills: ['demo/secret-dump'],
      capabilities: ['notify'],
    });
    expect(manifest.hitl).toEqual(['approve']);
    expect(manifest.disclaimers).toEqual(['demo-only']);
    expect(manifest.observe).toEqual({ categories: ['graph.policy'] });
    expect(Object.keys(manifest.policy).sort()).toEqual(['retry_limit', 'risk_mode']);

    // v1 enforcer accepts allowed nodes/recipes/skills and rejects forbidden ones
    expect(() => assertGraphManifestTemplate(manifest, lowered.template!)).not.toThrow();
    expect(() => assertGraphManifestRecipeAllowed(manifest, 'none', new Set(), 'store.read@1')).not.toThrow();
    expect(() => assertGraphManifestRecipeAllowed(manifest, 'cmd:lint')).not.toThrow();
    expect(() => assertGraphManifestSkillAllowed(manifest, 'demo/triage')).not.toThrow();

    expect(() => assertGraphManifestRecipeAllowed(manifest, 'vm-delete')).toThrow(/forbidden/);
    expect(() => assertGraphManifestRecipeAllowed(manifest, 'cmd:hq-repo-write')).toThrow(/forbidden/);
    expect(() => assertGraphManifestRecipeAllowed(manifest, 'none', new Set(), 'notify.channel@1')).toThrow(/forbidden/);
    expect(() => assertGraphManifestSkillAllowed(manifest, 'demo/secret-dump')).toThrow(/forbidden/);
    expect(() => assertGraphManifestSkillAllowed(manifest, 'other/skill')).toThrow(/graph\.manifest-denied/);
  });

  test('fails closed on allow/forbid conflicts, undeclared $policy refs, and invalid policy entries', () => {
    const conflict = `apiVersion: elanous.dev/graph/v2
graph: { id: conflict-demo, version: 1.0.0, layer: flow, purpose: conflict }
entry: step1
allow: { recipes: [deploy], capabilities: [store] }
forbid: { recipes: [deploy] }
nodes:
  - { id: step1, type: store, with: { op: list } }
edges:
  - { from: step1, to: done }
terminal: [done]
`;
    const conflictRes = lowerGraphV2(conflict);
    expect(conflictRes.template).toBeUndefined();
    expect(conflictRes.errors.some((e) => e.message.includes('충돌'))).toBe(true);

    const undeclaredRef = `apiVersion: elanous.dev/graph/v2
graph: { id: ref-demo, version: 1.0.0, layer: flow, purpose: undeclared ref }
entry: step1
policy:
  known_key: { type: string, default: ok }
nodes:
  - { id: step1, type: store, with: { op: list, extra: '$policy.missing_key' } }
edges:
  - { from: step1, to: done }
terminal: [done]
`;
    const refRes = lowerGraphV2(undeclaredRef);
    expect(refRes.template).toBeUndefined();
    expect(refRes.errors.some((e) => e.message.includes('missing_key'))).toBe(true);

    const badDefault = `apiVersion: elanous.dev/graph/v2
graph: { id: bad-default, version: 1.0.0, layer: flow, purpose: bad default }
entry: step1
policy:
  threshold: { type: int, bounds: [1, 3], default: 9 }
nodes:
  - { id: step1, type: store, with: { op: list } }
edges:
  - { from: step1, to: done }
terminal: [done]
`;
    const badDefaultRes = lowerGraphV2(badDefault);
    expect(badDefaultRes.template).toBeUndefined();
    expect(badDefaultRes.errors.some((e) => e.path.endsWith('/policy/threshold'))).toBe(true);

    const untypedPolicy = `apiVersion: elanous.dev/graph/v2
graph: { id: untyped-policy, version: 1.0.0, layer: flow, purpose: untyped }
entry: step1
policy: { require_review: true }
nodes:
  - { id: step1, type: store, with: { op: list } }
edges:
  - { from: step1, to: done }
terminal: [done]
`;
    const untypedRes = lowerGraphV2(untypedPolicy);
    expect(untypedRes.template).toBeUndefined();
    expect(untypedRes.errors.some((e) => e.path.endsWith('/policy') && e.message.includes('안전 거부'))).toBe(true);
  });

  test('loadGraphPluginFromDir and loadGraphManifestForFile consume v2-lowered manifests directly with v1 enforcement', () => {
    const dir = makeScratch('v2-plugin-manifest-');
    mkdirSync(join(dir, 'graphs'), { recursive: true });

    const validGraphYaml = `apiVersion: elanous.dev/graph/v2
graph: { id: v2-inline-policy, version: 1.0.0, layer: flow, purpose: inline policy manifest }
entry: read
allow:
  capabilities: [store]
  skills: [safe/*]
forbid:
  capabilities: [notify]
  recipes: [vm-delete]
policy:
  mode: { type: enum, values: [fast, safe], default: safe }
nodes:
  - id: read
    type: store
    requires: store.read@1
    with: { op: list, mode: '$policy.mode' }
edges:
  - { from: read, to: done }
terminal: [done]
`;
    const graphPath = join(dir, 'graphs/v2-inline.yaml');
    writeFileSync(graphPath, validGraphYaml, 'utf8');

    // Standalone file lookup without plugin.json returns the lowered v2 manifest
    const standaloneManifest = loadGraphManifestForFile(graphPath, 'v2-inline-policy');
    expect(standaloneManifest).toBeDefined();
    expect(standaloneManifest?.allow.capabilities).toEqual(['store']);
    expect(standaloneManifest?.forbid?.recipes).toEqual(['vm-delete']);

    // Plugin directory without redundant graphManifests entry in plugin.json loads and enforces v2 manifest
    writeFileSync(
      join(dir, 'plugin.json'),
      JSON.stringify({
        name: 'v2-policy-plugin',
        version: '1.0.0',
        contributes: { graphs: ['graphs/v2-inline.yaml'] },
        extensions: { 'ai.elanous': { capabilities: ['store'] } },
      }),
      'utf8',
    );
    const loaded = loadGraphPluginFromDir(dir);
    expect(loaded.graphs['v2-inline-policy']?.manifest.allow.capabilities).toEqual(['store']);
    expect(loaded.graphs['v2-inline-policy']?.manifest.forbid?.capabilities).toEqual(['notify']);

    // Forbidden capability inside v2 graph is denied by v1 enforcer at load time
    writeFileSync(
      graphPath,
      validGraphYaml.replace('requires: store.read@1', 'requires: notify.channel@1').replace('type: store', 'type: notify'),
      'utf8',
    );
    expect(() => loadGraphPluginFromDir(dir)).toThrow(/forbidden/);
  });
});
