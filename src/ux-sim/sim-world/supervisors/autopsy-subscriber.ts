import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUTOPSY_SUPERVISOR_GRAPH_PATH,
  handleAutopsyReleaseEvent,
  readAutopsyLedger,
} from '../../../release-loop/release-failure-attribution.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runAutopsySubscriberSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const stateRoot = mkdtempSync(join(tmpdir(), `sim-autopsy-s${seed}-`));
  const prNum = 41900 + seed;
  const cut = `cutsha${seed}`;
  const prev = `prevsha${seed}`;
  const tag = `v0.4.${seed}`;

  const stubGit = (_repo: string, args: readonly string[]): string => {
    const cmd = args.join(' ');
    if (cmd === `rev-parse --verify ${tag}^{commit}`) return prev;
    if (cmd === `rev-list --first-parent ${cut}`) return `${cut}\n${prev}`;
    if (cmd === `rev-list --first-parent --reverse ${prev}..${cut}`) return cut;
    if (cmd === `show -s --format=%s ${cut}`) return `fix(sim): change (#${prNum})`;
    if (cmd === `rev-parse ${cut}^`) return prev;
    if (cmd === `diff --name-only ${prev} ${cut}`) return 'src/sim/mod.ts';
    if (cmd === `ls-tree -r --name-only ${cut}`) return 'src/sim/mod.test.ts\nsrc/sim/mod.ts';
    if (args[0] === 'show' && args[1] === `${cut}:src/sim/mod.test.ts`) return "import { x } from './mod.js';\nexport const y = x;\n";
    if (args[0] === 'show' && args[1] === `${cut}:src/sim/mod.ts`) return 'export const x = 1;\n';
    throw new Error(`unexpected git args: ${cmd}`);
  };

  try {
    const parsed = parseGraphTemplateYaml(readFileSync(AUTOPSY_SUPERVISOR_GRAPH_PATH, 'utf8'), AUTOPSY_SUPERVISOR_GRAPH_PATH);
    if (parsed.errors.length !== 0) {
      return { ok: false, reason: 'autopsy-graph-yaml-invalid', diff: JSON.stringify(parsed.errors) };
    }

    const res = handleAutopsyReleaseEvent(
      {
        eventId: `ev-autopsy-s${seed}`,
        eventType: seed % 2 === 0 ? 'release.failed' : 'release.expired',
        repo: stateRoot,
        previousTag: tag,
        cutCommit: cut,
        failureIds: ['src/sim/mod.test.ts > fails'],
      },
      { stateRoot, runGit: stubGit },
    );
    const ledger = readAutopsyLedger(stateRoot);
    if (!res.handled || !res.recordOnly || ledger.length !== 1 || ledger[0]!.attributions[0]?.causePrs[0] !== prNum) {
      return { ok: false, reason: 'autopsy-attribution-mismatch', diff: JSON.stringify({ res, ledger }) };
    }

    ctx.recorder.event('sup:autopsy-subscriber', { seed, prNum, ledgerCount: ledger.length });
    return { ok: true };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-AUTOPSY-SUBSCRIBER',
    title: 'AUTOPSY-SUBSCRIBER: subscribes to release.failed/release.expired and records PR attributions read-only',
    run: runAutopsySubscriberSim,
  },
];
