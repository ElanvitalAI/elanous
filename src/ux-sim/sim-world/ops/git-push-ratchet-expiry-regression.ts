import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPushRatchetPreflight } from '../../../git-fs/ratchet-preflight.js';
import type { SimWorldScenario } from '../types.js';

const RULES = 'scripts/ratchets/resource-facts-literals.ts';
const BASELINE = 'scripts/ratchets/resource-facts-literals.baseline.json';
const HOLD = 'graphs/policies/land-review-hold.yaml';
const NEW_DELEGATION = 'graphs/policies/fixture-delegation.yaml';
const BASELINED = 'graphs/policies/fixture-existing.yaml';
const EXPIRY_ROW = "  expires_at: '" + "2026-12-12T06:20:00+09:00'\n";

async function preflightWithOlderBundledRules(executionRoot: string, rules: string): Promise<typeof runPushRatchetPreflight> {
  const sourceRoot = fileURLToPath(new URL('../../../../', import.meta.url));
  const entry = 'src/git-fs/ratchet-preflight.ts';
  // The preflight also imports the always-ratchets list (ALWAYS_RATCHETS_POLICY_PATH): it is copied beside the older rules.
  for (const relativePath of [entry, 'scripts/ratchets/host-literals-new.ts', 'scripts/ratchets/llm-catalog-literals.ts', 'scripts/ratchets/always-ratchets.ts']) {
    const destination = join(executionRoot, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(sourceRoot, relativePath), destination);
  }
  symlinkSync(join(sourceRoot, 'src/kit'), join(executionRoot, 'src/kit'), 'dir');
  writeFileSync(join(executionRoot, RULES), rules);
  const preflight = await import(join(executionRoot, entry)) as typeof import('../../../git-fs/ratchet-preflight.js');
  return preflight.runPushRatchetPreflight;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GIT-PUSH-RATCHET-EXPIRY-REGRESSION',
    title: 'Push ratchet preflight uses target-tree rules and fails closed on invalid modules',
    async run(ctx) {
      const source = readFileSync(new URL('../../../../' + RULES, import.meta.url), 'utf8');
      const registryEntry = ", '" + HOLD + "'";
      if (!source.includes(registryEntry)) {
        return { ok: false, diff: 'Missing resource ratchet registry entry: ' + HOLD };
      }
      const newer = source.replace(registryEntry, registryEntry + ", '" + NEW_DELEGATION + "'");
      const older = source.replace(registryEntry, '');
      const olderPreflight = await preflightWithOlderBundledRules(join(ctx.universeRoot, 'older-execution'), older);
      const cases = [
        { name: 'newer-target', rules: newer, violations: [] },
        { name: 'older-execution-newer-target', rules: newer, preflight: olderPreflight, violations: [] },
        {
          name: 'older-execution-unloadable-target',
          rules: 'export const KINDS = ;\n',
          preflight: olderPreflight,
          violations: [
            '[resource] graphs/policies/fixture-delegation.yaml: expiry 1 > 0',
            '[resource] graphs/policies/land-review-hold.yaml: expiry 1 > 0',
          ],
        },
        {
          name: 'newer-target-without-baseline-allowance',
          rules: newer,
          baseline: '{}',
          violations: ['[resource] graphs/policies/fixture-existing.yaml: expiry 1 > 0'],
        },
        {
          name: 'older-target',
          rules: older,
          violations: [
            '[resource] graphs/policies/fixture-delegation.yaml: expiry 1 > 0',
            '[resource] graphs/policies/land-review-hold.yaml: expiry 1 > 0',
          ],
        },
        {
          name: 'unloadable-target',
          rules: 'export const KINDS = ;\n',
          violations: ['[resource] graphs/policies/fixture-delegation.yaml: expiry 1 > 0'],
        },
        {
          name: 'incomplete-target',
          rules: "export const KINDS = ['expiry'];\nexport const growth = () => [];\n",
          violations: ['[resource] graphs/policies/fixture-delegation.yaml: expiry 1 > 0'],
        },
      ];

      const mismatches = [];
      for (const fixture of cases) {
        const repo = join(ctx.universeRoot, fixture.name);
        const files = {
          [RULES]: fixture.rules,
          [BASELINE]: fixture.baseline ?? JSON.stringify({ expiry: { [BASELINED]: 1 } }),
          [HOLD]: 'absence_delegation:\n' + EXPIRY_ROW,
          [NEW_DELEGATION]: 'absence_delegation:\n' + EXPIRY_ROW,
          [BASELINED]: 'absence_delegation:\n' + EXPIRY_ROW,
        };
        for (const [relativePath, body] of Object.entries(files)) {
          const path = join(repo, relativePath);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, body);
        }
        const git = (...args: string[]) => execFileSync('git', [
          '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false',
          '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...args,
        ], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
        git('init', '-q', '-b', 'main');
        // The preflight measures against the merge base with origin/main and refuses without one («a missing diff is not an empty
        // diff»). The fixture's base is an empty commit, so every file of the fixture is the branch's own change, as before.
        git('commit', '-q', '--allow-empty', '-m', 'Empty base');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        git('add', '-A');
        git('commit', '-qm', 'Commit target rules, baseline, and delegation policies');

        const preflight = fixture.preflight ?? runPushRatchetPreflight;
        const { ok, violations } = preflight(repo);
        ctx.recorder.event('push-ratchet.verdict', { fixture: fixture.name, ok, violations });
        if (ok !== (fixture.violations.length === 0)
          || JSON.stringify(violations) !== JSON.stringify(fixture.violations)) {
          mismatches.push({ fixture: fixture.name, ok, violations, expected: fixture.violations });
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: cases.length, completed: cases.length - mismatches.length });
      return mismatches.length === 0
        ? { ok: true }
        : { ok: false, reason: 'Unexpected push ratchet verdicts', diff: JSON.stringify(mismatches) };
    },
  },
];
