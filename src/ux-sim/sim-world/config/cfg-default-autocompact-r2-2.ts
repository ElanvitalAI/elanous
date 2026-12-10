// CFG-DEFAULT-AUTOCOMPACT-R2-2 — verifies:
// Chat retains its existing compaction defaults without retired config reads, combining:
//   - Policy-loaded numeric values from `chat-auto-compact.yaml` (`preserveFirstN`, `preserveLastN`, `triggerRatio`)
//   - Module-local boolean defaults (`enabled: true`, `partial: true`) & unchanged default `workingBudgetTokens` (256_000)
//   - Rejection of missing/empty/malformed/oversized policy packs
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildUserConfig, saveUserConfig } from '../../../user-config.js';
import { loadChatAutoCompactPolicy, parseChatAutoCompactPolicy } from '../../../user-config/chat-auto-compact-policy.js';
import { CHAT_DEFAULTS, parseChatConfig } from '../../../user-config/chat.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function assertThrows(fn: () => unknown): string | null {
  try {
    fn();
    return 'did not throw';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  const cfgPath = join(root, `user-config-${seed}.json`);

  // 1) Valid policy + effective defaults
  const policy = loadChatAutoCompactPolicy();
  const expected = { enabled: true, partial: true, workingBudgetTokens: 256_000, preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 };
  if (JSON.stringify(policy) !== JSON.stringify({ preserveFirstN: 1, preserveLastN: 4, triggerRatio: 0.85 })) {
    return fail('loaded policy mismatch', JSON.stringify(policy));
  }
  if (JSON.stringify(CHAT_DEFAULTS.autoCompact) !== JSON.stringify(expected) ||
      JSON.stringify(parseChatConfig({}).autoCompact) !== JSON.stringify(expected)) {
    return fail('CHAT_DEFAULTS or parseChatConfig({}) altered compaction defaults', JSON.stringify(CHAT_DEFAULTS.autoCompact));
  }

  // 2) Legacy retired overrides ignored; active budget + summarizer preserved through build/save roundtrip
  const customBudget = 256_000 + seed * 10_000;
  writeFileSync(cfgPath, JSON.stringify({
    chat: {
      autoCompact: {
        enabled: false,
        partial: false,
        preserveFirstN: 3,
        preserveLastN: 9,
        triggerRatio: 0.65,
        workingBudgetTokens: customBudget,
        summarizerModel: 'synth-compact',
      },
    },
  }));
  const loaded = buildUserConfig(cfgPath);
  if (JSON.stringify(loaded.chat.autoCompact) !== JSON.stringify({ ...expected, workingBudgetTokens: customBudget, summarizerModel: 'synth-compact' })) {
    return fail('legacy retired overrides leaked or active settings lost', JSON.stringify(loaded.chat.autoCompact));
  }
  saveUserConfig(loaded, cfgPath);
  const reloaded = buildUserConfig(cfgPath);
  if (reloaded.chat.autoCompact.enabled !== true || reloaded.chat.autoCompact.partial !== true || reloaded.chat.autoCompact.workingBudgetTokens !== customBudget) {
    return fail('roundtrip failed after saveUserConfig', JSON.stringify(reloaded.chat.autoCompact));
  }

  // 3) Missing file, empty input, oversized input, and malformed packs all reject cleanly
  const missingErr = assertThrows(() => loadChatAutoCompactPolicy(join(root, 'missing-chat-auto-compact.yaml')));
  const emptyErr = assertThrows(() => parseChatAutoCompactPolicy(''));
  const hugeYaml = `version: 1\npreserveFirstN: 1\npreserveLastN: 4\ntriggerRatio: 0.85\n${Array.from({ length: 80 }, (_, i) => `k${i}: ${i}`).join('\n')}\n`;
  const oversizedErr = assertThrows(() => parseChatAutoCompactPolicy(hugeYaml));
  const malformedErr = assertThrows(() => parseChatAutoCompactPolicy('version: ['));
  if (!missingErr || missingErr === 'did not throw' ||
      !emptyErr || emptyErr === 'did not throw' ||
      !oversizedErr || oversizedErr === 'did not throw' ||
      !malformedErr || malformedErr === 'did not throw') {
    return fail('loader did not reject invalid inputs', JSON.stringify({ missingErr, emptyErr, oversizedErr, malformedErr }));
  }

  return {
    seed,
    enabled: reloaded.chat.autoCompact.enabled,
    partial: reloaded.chat.autoCompact.partial,
    preserveFirstN: reloaded.chat.autoCompact.preserveFirstN,
    preserveLastN: reloaded.chat.autoCompact.preserveLastN,
    triggerRatio: reloaded.chat.autoCompact.triggerRatio,
    workingBudgetTokens: reloaded.chat.autoCompact.workingBudgetTokens,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    rmSync(dir, { recursive: true, force: true });
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('cfg-default-autocompact-r2-2', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CFG-DEFAULT-AUTOCOMPACT-R2-2',
    title: 'Chat retains its existing compaction defaults without retired config reads',
    run,
  },
];
