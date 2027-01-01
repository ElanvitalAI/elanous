import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { isSpotFact } from '../../../kit/resource-facts/spot-fact.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldScenarios as original } from './GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
// Match concrete generated instance names, not the provider-prefix policy itself.
const instance = /\bspot-(?:aws|gcp|azure)-[a-z0-9][a-z0-9-]*/i;
const extensions = new Set(['.json', '.yaml', '.yml', '.toml', '.ini', '.conf', '.cfg', '.service', '.sh', '.env', '.ps1', '.bat', '.cmd', '.plist', '.xml', '.properties', '.tf', '.tfvars', '.nix', '.tmpl', '.j2', '.tpl']);
const deploymentSource = new Set(['.ts', '.js', '.mjs', '.cjs', '.py', '.rb']);
function shipped(path: string): boolean {
  const parts = path.split('/');
  if (['docs', 'test', 'tests', 'evidence', 'artifacts', 'examples', 'data', 'probes'].includes(parts[0]!) || path.startsWith('src/ux-sim/')) return false;
  if (parts.some(p => ['test', 'tests', 'fixtures', '__tests__'].includes(p)) || /\.(?:test|spec)\./.test(path)) return false;
  const ext = extname(path);
  const deploy = ['docker', 'deploy', 'deployment', 'scripts', 'bin', '.github'].includes(parts[0]!);
  return extensions.has(ext) || /(?:^|\/)(?:Dockerfile(?:\.[^/]*)?|Makefile)$/.test(path)
    || (deploy && (!ext || deploymentSource.has(ext)));
}
function offending(rootDir: string, paths: readonly string[], spotNames: readonly string[]): string[] {
  const found: string[] = [];
  const known = spotNames.map(name => new RegExp(`(?<![a-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_-])`, 'i'));
  for (const path of paths) {
    const lines = readFileSync(join(rootDir, path), 'utf8').split('\n');
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n]!;
      if (!/^\s*(?:#|\/\/)/.test(line) && (instance.test(line) || known.some(name => name.test(line)))) found.push(`${path}:${n + 1}`);
    }
  }
  return found;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-SPOT-SLOTS-OF-THE-SMALL-SERVER-REST-REMAINING',
  title: 'Spot slots follow policy and memory without shipped host overrides',
  async run(ctx) {
    const baseline = await original[0]!.run(ctx);
    if (!baseline.ok) return baseline;
    const fixture = join(ctx.universeRoot, 'spot-config-fixture');
    const ledgerPath = join(ctx.universeRoot, 'spot-config-identities', 'resource-ledger.jsonl');
    mkdirSync(dirname(ledgerPath), { recursive: true });
    const recorded = writeHost({ op: 'add', host: 'moon-silver', kind: 'vm', by: 'guardian', reason: 'synthetic spot identity', addTags: ['billing:spot'] }, { ledgerPath });
    if (recorded.result !== 'applied' && recorded.result !== 'noop') return simWorldFailure(`spot identity registration: ${recorded.result}: ${recorded.why}`);
    const policyFile = join(ctx.universeRoot, 'spot-config-identities', 'policy.json');
    // ps1-encoding: not-ps1 fixture policy JSON
    writeFileSync(policyFile, '{}');
    const spotNames = resourceFacts({ ledgerPath, policyFile, fresh: true, tagSchema: null }).hosts.filter(isSpotFact).map(f => f.host);
    if (!spotNames.includes('moon-silver')) return simWorldFailure('synthetic spot identity missing from resource facts');
    const safe = 'deploy/fixed.json';
    mkdirSync(dirname(join(fixture, safe)), { recursive: true });
    // ps1-encoding: not-ps1 fixture fixed.json
    writeFileSync(join(fixture, safe), '{"hostCaps":{"moon-silvery":6,"fixed-silver":6}}\n');
    if (offending(fixture, [safe].filter(shipped), spotNames).length !== 0) return simWorldFailure('fixed or longer unrelated host rejected');
    const samples = [
      ['graphs/policies/sample.yaml', 'capacity_by_host: { spot-aws-12050958-abcd: 3 }\n'],
      ['docker/deploy.env', 'GATE_SLOTS=ubuntu@spot-gcp-12050958-abcd=4\n'],
      ['deploy/service.json', '{"worker":"spot-aws-12050958-abcd","parallelism":2}\n'],
      ['deploy/worker.tf', 'instance = "spot-azure-12050958-abcd"\n'],
      ['docker/warm-control/worker.yaml.tmpl', 'target: spot-azure-12050958-abcd\n'],
      ['scripts/deploy/worker', 'exec ssh spot-gcp-12050958-abcd run\n'],
      ['docker/runner/Dockerfile.lite', 'ENV HOST=spot-aws-12050958-abcd\n'],
      ['deploy/alias.json', '{"perHost":{"moon-silver":3}}\n'],
      ['scripts/deploy/alias', 'exec ssh moon-silver.example.test run\n'],
    ] as const;
    for (const [path, body] of samples) {
      mkdirSync(dirname(join(fixture, path)), { recursive: true });
      // ps1-encoding: not-ps1 fixture deployment samples contain no PowerShell paths
      writeFileSync(join(fixture, path), body);
    }
    const examples = offending(fixture, samples.map(([path]) => path).filter(shipped), spotNames);
    if (examples.length !== 9) return simWorldFailure(`expected 9 forbidden fixture files, observed ${JSON.stringify(examples)}`);
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean).filter(shipped);
    if (tracked.length === 0) return simWorldFailure('no shipped configuration or deployment files were read');
    const violations = offending(root, tracked, spotNames);
    if (violations.length !== 0) return simWorldFailure(`shipped spot instance names: ${JSON.stringify(violations)}`);
    ctx.recorder.event('spot-config-coverage', { files: tracked.length, fixtureViolations: examples.length });
    return { ok: true };
  },
}];
