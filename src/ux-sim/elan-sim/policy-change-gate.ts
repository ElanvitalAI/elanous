import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { loadElanSimPolicy, REPO_ROOT } from './policy.js';
import { exitCodeOf, registeredScenes, runElanSimFile, type ElanSimFileResult } from './run.js';

const AGENT_ID = /^[a-z][a-z0-9-]*$/u;
const POLICY_PATH = /graphs\/policies\/[\w./-]+/gu;

export async function runPolicyChangeGate(paths: readonly string[], repoRoot = REPO_ROOT) {
  const agents = new Set<string>();
  const policies = new Set<string>();
  for (const path of paths) {
    if (basename(path) === 'agent.yaml') agents.add(basename(dirname(path)));
    if (path.startsWith('graphs/policies/')) policies.add(path);
  }

  const warnings: string[] = [];
  const policy = loadElanSimPolicy(join(repoRoot, 'graphs/policies/elan-sim.yaml'));
  const watched = new Set<string>();
  if (policies.size) {
    const cards = join(repoRoot, 'graphs/loop-agents');
    const matched = new Set<string>();
    // Card names cover named policies. File references in cards also cover shared policies.
    for (const agent of readdirSync(cards).filter(name => AGENT_ID.test(name)).sort()) {
      const card = join(cards, agent, 'agent.yaml');
      if (!existsSync(card)) continue;
      const refs = new Set(readFileSync(card, 'utf8').match(POLICY_PATH));
      for (const path of policies) {
        if (agent !== basename(path, extname(path)) && !refs.has(path)) continue;
        matched.add(path);
        agents.add(agent);
      }
    }
    // elan-sim.yaml gate.watch: shared policies no card names (trigger-registry · sup-audit-kpi …) → their world / agent scene dirs
    for (const path of policies) for (const id of policy.gateWatch[path] ?? []) { matched.add(path); agents.add(id); watched.add(id); }
    for (const path of policies) {
      if (!matched.has(path)) warnings.push(`No ELAN scene mapped to ${path}. Suggested cell: add a policy-change scene for ${path}.`);
    }
  }

  const results: ElanSimFileResult[] = [];
  if (agents.size) {
    for (const agent of [...agents].sort()) {
      const files = AGENT_ID.test(agent) ? registeredScenes(agent, policy, repoRoot) : [];
      // a gate.watch id is a promise that the policy is guarded — no scene there (a typo · a deleted dir) fails closed (exit 2)
      if (!files.length && watched.has(agent)) results.push({ file: `${policy.scenesRoot}/${agent}`, receipt: null, errors: [`gate.watch names ${agent} but it has no registered scene (${policy.scenesRoot}/${agent}/*.yaml)`] });
      else if (!files.length) warnings.push(`No registered ELAN scene for ${agent}. Suggested cell: add an ELAN scene for ${agent}.`);
      for (const file of files) results.push(await runElanSimFile(file, agent, { policy, repoRoot }));
    }
  }
  return { warnings, results, exitCode: results.length ? exitCodeOf(results) : 0 };
}

if (import.meta.main) {
  const gate = await runPolicyChangeGate(process.argv.slice(2));
  for (const warning of gate.warnings) console.warn(`PREGATE_WARNING ${warning}`);
  for (const { file, receipt, errors } of gate.results) {
    console.log(`${receipt?.scene ?? basename(file)}: ${receipt?.verdict ?? 'error'}`);
    for (const error of errors) console.error(error);
    if (receipt?.reason) console.error(receipt.reason);
    for (const row of receipt?.expect ?? []) {
      if (!row.pass) console.error(`Failed expectation: ${JSON.stringify(row.expect)}`);
    }
  }
  process.exitCode = gate.exitCode;
}
