import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// HOT-FILE-SPLIT-ELANSTAGE-TEST-85E7A0 — the stage test file is split into feature test files around one harness.
// The scene copies the chat folder's ElanStage* files into its own universe and reads the structure there:
// line counts, who imports the harness, no harness → test import (cycle 0), and every main test title exactly once.
const cell = 'HOT-FILE-SPLIT-ELANSTAGE-TEST-85E7A0';
const chatDir = join(import.meta.dir, '..', '..', '..', '..', 'apps', 'pwa', 'src', 'components', 'chat');
const hot = 'ElanStage.test.tsx';
const harness = 'ElanStage.browser-test-support.ts';
// Source: origin/main 3f4867964c apps/pwa/src/components/chat/ElanStage.test.tsx — 271 lines, these six titles.
const mainLines = 271;
const mainTitles = [
  'the chat blooms into five Elan tiles, shows the ask and the send-back, then folds back into the chat',
  'the asking tile carries the one decision card when the ledger has the ask (organ ⊕ node)',
  'a captainless union replay draws its actual members without inventing a captain',
  'tile motions: petals once per tile, the send-back shake waits for the pulse, collapse folds members into the captain',
  'DESKTOP-SIDE-PANEL-WORK: a chat with no project, in the desktop app, reads the organs and says each start and end as a stage-link line',
  'the still wires (§8a): a dashed wait · a question bubble · under reduce-motion the red send-back arrow with its reason',
];

export interface StageSplitReceipt {
  readonly lines: Record<string, number>;
  readonly testFiles: readonly string[];
  readonly harnessImporters: readonly string[];
  readonly cycles: number;
  readonly titles: Record<string, number>;
}

/** Read the split's structure from a folder holding the ElanStage* files. */
export function stageSplitReceipt(dir: string): StageSplitReceipt {
  const files = readdirSync(dir).filter((f) => f.startsWith('ElanStage')).sort();
  const text = (f: string) => readFileSync(join(dir, f), 'utf8');
  const lines = Object.fromEntries(files.map((f) => [f, text(f).split('\n').length - 1]));
  const testFiles = files.filter((f) => f.endsWith('.test.tsx'));
  const imports = (f: string) => [...text(f).matchAll(/from '\.\/([^']+)'/g)].map((m) => m[1]!);
  const harnessImporters = files.filter((f) => imports(f).includes(harness.replace(/\.ts$/, '')));
  const cycles = files.includes(harness) ? imports(harness).filter((i) => i.includes('.test')).length : 0;
  const titles: Record<string, number> = {};
  for (const f of testFiles) for (const m of text(f).matchAll(/^test\('((?:[^'\\]|\\.)*)'/gm)) titles[m[1]!] = (titles[m[1]!] ?? 0) + 1;
  return { lines, testFiles, harnessImporters, cycles, titles };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'ElanStage.test.tsx splits into feature test files with one shared harness; the six tests are still there and no title stands twice',
  async run(ctx) {
    for (const f of readdirSync(chatDir).filter((f) => f.startsWith('ElanStage'))) copyFileSync(join(chatDir, f), join(ctx.universeRoot, f));
    const r = stageSplitReceipt(ctx.universeRoot);
    const evidence = {
      hotBefore: mainLines, hotAfter: r.lines[hot] ?? -1, testFiles: r.testFiles.length,
      harnessImporters: r.harnessImporters.length, cycles: r.cycles,
      // All 6 original split tests remain present once each, and no test title is duplicated (new feature tests like #56023 are allowed).
      sameTests: mainTitles.every((t) => r.titles[t] === 1) && Object.values(r.titles).every((n) => n === 1),
    };
    ctx.recorder.event('pwa.hot-file-split-elanstage-test', evidence);
    const ok = evidence.hotAfter > 0 && evidence.hotAfter < mainLines && evidence.testFiles >= 2
      && evidence.harnessImporters === evidence.testFiles && evidence.cycles === 0 && evidence.sameTests;
    return ok ? { ok: true } : { ok: false, reason: 'split-structure', diff: JSON.stringify(evidence) };
  },
}];
