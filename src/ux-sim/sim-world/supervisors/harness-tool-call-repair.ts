import {
  loadToolCallRepairPolicy,
  resolveToolCallRepair,
  suggestClosestEditSnippet,
} from '../../../core-turn/tool-call-repair.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runHarnessToolCallRepair(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadToolCallRepairPolicy();
  const suffix = `Seed${seed}`;
  const readTool = `InspectState${suffix}`;
  const writeTool = `DeleteState${suffix}`;
  const credTool = `SecretToken${suffix}`;
  const catalog = [readTool, writeTool, credTool, `FetchDocA${suffix}`, `FetchDocB${suffix}`];

  // 1. Unique normalized read-only tool call -> repaired
  const normalizedName = `functions.inspect_state_seed${seed}`;
  const norm = resolveToolCallRepair(normalizedName, catalog, policy);
  if (norm.kind !== 'repaired' || norm.repairedName !== readTool) {
    return { ok: false, reason: 'normalized-repair-failed', diff: JSON.stringify(norm) };
  }

  // 2. Destructive tool typo -> refused (suggest-only)
  const destructive = resolveToolCallRepair(`delete_state_seed${seed}`, catalog, policy);
  if (destructive.kind !== 'blocked-sensitive' || !destructive.message.includes('Did you mean')) {
    return { ok: false, reason: 'destructive-not-blocked', diff: JSON.stringify(destructive) };
  }

  // 3. Credential tool typo -> refused (suggest-only)
  const cred = resolveToolCallRepair(`secret-token-seed${seed}`, catalog, policy);
  if (cred.kind !== 'blocked-sensitive' || !cred.message.includes(credTool)) {
    return { ok: false, reason: 'credential-not-blocked', diff: JSON.stringify(cred) };
  }

  // 4. Ambiguous fuzzy candidate -> refused with Did you mean
  const amb = resolveToolCallRepair(`FetchDocX${suffix}`, catalog, policy);
  if (amb.kind !== 'ambiguous' || !amb.message.includes('Did you mean')) {
    return { ok: false, reason: 'ambiguous-auto-repaired', diff: JSON.stringify(amb) };
  }

  // 5. Edit old_string mismatch -> closest line snippet suggestion (no write)
  const doc = [
    `const header = "seed-${seed}";`,
    `function renderState${seed}(input: string) {`,
    `  return input.trim().toUpperCase();`,
    `}`,
  ].join('\n');
  const snippet = suggestClosestEditSnippet(
    doc,
    `function renderState${seed}(input: string) {\n  return input.trim().toLowerCase();`,
    policy,
  );
  if (!snippet.found || snippet.startLine !== 2) {
    return { ok: false, reason: 'edit-snippet-missing', diff: JSON.stringify(snippet) };
  }

  ctx.recorder.event('sup:harness-tool-call-repair', {
    seed,
    repairedName: norm.repairedName,
    blockedDestructive: destructive.candidates[0],
    blockedCredential: cred.candidates[0],
    snippetLine: snippet.startLine,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-HARNESS-TOOL-CALL-REPAIR',
    title: 'HARNESS-TOOL-CALL-REPAIR: tool name normalization, sensitive refusal, ambiguity guard, and edit snippet suggestion',
    run: runHarnessToolCallRepair,
  },
];
