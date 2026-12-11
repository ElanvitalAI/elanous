import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const INVEST_ORGAN_YAML = join(REPO_ROOT, 'graphs/loop-agents/_organs/invest/organ.yaml');
const DECLARED_ORGAN = 'dev-mission';

export interface InvestLedgerAdaptObservation {
  readonly head: string;
  readonly yamlPresent: boolean;
  readonly loadedNames: readonly string[];
  readonly investLoaded: boolean;
  readonly declaredOrganLoaded: boolean;
  readonly investCliExitCode: number;
  readonly investCliStderr: string;
  readonly declaredCliExitCode: number;
  readonly declaredCliStdout: string;
  readonly outOfCondition: {
    readonly unknownOrganExitCode: number;
    readonly unknownOrganRefused: boolean;
    readonly unknownOrganStderr: string;
  };
  readonly inputFailures: { readonly readError: string; readonly emptyErrors: readonly string[] };
  readonly contractGreen: boolean;
  readonly verdict: 'RED' | 'GREEN';
}

/** origin/main processing path: the organ loader plus `eln elan organs` in a temp config dir. */
export async function probeInvestLedgerAdapt(configDir: string): Promise<InvestLedgerAdaptObservation> {
  const loaded = loadOrgans(REPO_ROOT);
  const loadedNames = loaded.map(row => row.name).sort();
  const yamlPresent = existsSync(INVEST_ORGAN_YAML);
  const investLoaded = loaded.some(row => row.name === 'invest' && row.spec !== null && row.errors.length === 0);
  const declaredOrganLoaded = loaded.some(row => row.name === DECLARED_ORGAN && row.spec !== null && row.errors.length === 0);

  const cli = (organ: string) => simCli(
    ['--config-dir', configDir, 'elan', 'organs', '--organ', organ, '--json'],
    {
      mode: 'spawn',
      stateRoot: configDir,
      configRoot: configDir,
      allowPaths: [['elan', 'organs']],
      timeoutMs: 30_000,
    },
  );
  const investCli = await cli('invest');
  const declaredCli = await cli(DECLARED_ORGAN);
  const unknownCli = await cli('not-an-organ');

  // Exercise real loader failures in a separate synthetic root, never in the baseline checkout.
  const fixture = mkdtempSync(join(tmpdir(), 'organ-inputs-'));
  let readError = '';
  let emptyErrors: readonly string[] = [];
  try {
    const organ = join(fixture, 'graphs/loop-agents/_organs/invest');
    mkdirSync(join(organ, 'organ.yaml'), { recursive: true });
    try { loadOrgans(fixture, undefined, []); }
    catch (error) { readError = String(error); }
    rmSync(join(organ, 'organ.yaml'), { recursive: true });
    writeFileSync(join(organ, 'organ.yaml'), '');
    emptyErrors = loadOrgans(fixture, undefined, []).find(row => row.name === 'invest')?.errors ?? [];
  } finally { rmSync(fixture, { recursive: true, force: true }); }

  const contractGreen = yamlPresent
    && investLoaded
    && investCli.exitCode === 0
    && declaredOrganLoaded
    && declaredCli.exitCode === 0
    && unknownCli.exitCode !== 0;

  return {
    head: process.env.ELAN_BASELINE_HEAD ?? 'origin/main',
    yamlPresent,
    loadedNames,
    investLoaded,
    declaredOrganLoaded,
    investCliExitCode: investCli.exitCode,
    investCliStderr: investCli.stderr.trim(),
    declaredCliExitCode: declaredCli.exitCode,
    declaredCliStdout: declaredCli.stdout.trim().slice(0, 240),
    outOfCondition: {
      unknownOrganExitCode: unknownCli.exitCode,
      unknownOrganRefused: unknownCli.exitCode !== 0 && unknownCli.stderr.includes('no organ not-an-organ'),
      unknownOrganStderr: unknownCli.stderr.trim(),
    },
    inputFailures: { readError, emptyErrors },
    contractGreen,
    verdict: contractGreen ? 'GREEN' : 'RED',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-INVEST-LEDGER-ADAPT',
  title: 'Record whether the invest ledger-adapt organ matches its YAML boundary on origin/main',
  async run(ctx) {
    const obs = await probeInvestLedgerAdapt(ctx.universeRoot);
    ctx.recorder.event('elan-organ-invest-ledger-adapt.baseline', { ...obs, loadedNames: [...obs.loadedNames] });
    if (obs.contractGreen) return { ok: true };
    return {
      ok: false,
      reason: 'baseline-red',
      diff: `verdict=${obs.verdict} yaml=${obs.yamlPresent} loaded=${obs.investLoaded} cli=${obs.investCliExitCode} outside=${obs.outOfCondition.unknownOrganRefused}`,
    };
  },
}];
