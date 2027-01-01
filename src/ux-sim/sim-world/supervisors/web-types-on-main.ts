// WEB-TYPES-ON-MAIN — real cycle and compiler against a small isolated web project.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAIN_TYPECHECK_CONFIGS, MAIN_TYPECHECK_CRON, runMainTypecheckCycle } from '../../../../scripts/ci-typecheck-changed.js';
import type { SimWorldScenario } from '../types.js';

const RED_HEAD = 'a'.repeat(40);
const CLEAN_HEAD = 'b'.repeat(40);
const UNMEASURED_HEAD = 'c'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEB-TYPES-ON-MAIN',
  title: 'Main web types are checked once per commit and incidents identify the PR',
  async run({ universeRoot: parentRoot, recorder }) {
    mkdirSync(parentRoot, { recursive: true });
    const universeRoot = mkdtempSync(join(parentRoot, 'web-types-on-main-'));
    try {
    const pwa = join(universeRoot, 'apps', 'pwa');
    mkdirSync(join(pwa, 'src'), { recursive: true });
    const options = { noEmit: true, strict: true, types: [], skipLibCheck: true };
    writeFileSync(join(universeRoot, 'tsconfig.pwa-env.json'), JSON.stringify({ compilerOptions: options, files: ['apps/pwa/next-env.d.ts', 'apps/pwa/src/page.ts'] }));
    writeFileSync(join(pwa, 'tsconfig.json'), JSON.stringify({ compilerOptions: options, files: ['next-env.d.ts', 'src/page.ts'] }));
    const statePath = join(universeRoot, 'main-typecheck.json');
    let builds = 0;
    const lines: string[] = [];
    const run = (head: string, build: { ran: boolean; why?: string } = { ran: true }) => runMainTypecheckCycle({
      cwd: universeRoot, statePath, head: () => head, isHeadquarters: () => false,
      // Simulated external build writes its declaration; the compiler and product cycle are real.
      buildPwa: () => { builds++; if (!build.ran) return { out: '', ...build }; writeFileSync(join(pwa, 'next-env.d.ts'), 'interface ProcessEnv { NODE_ENV: string }\n'); return { out: '', ran: true }; },
      originatingPr: (commit) => commit === RED_HEAD ? 50549 : undefined,
      log: (line) => { lines.push(line); recorder.event('main-typecheck-result', { line }); },
    });
    ok(MAIN_TYPECHECK_CRON === '*/30 * * * *');
    deepStrictEqual([...MAIN_TYPECHECK_CONFIGS], ['tsconfig.pwa-env.json', 'apps/pwa/tsconfig.json']);
    writeFileSync(join(pwa, 'src/page.ts'), 'const environment: ProcessEnv = {};\n');
    const red = run(RED_HEAD);
    ok(red.status === 'fail', `missing NODE_ENV must fail, got ${red.status}: ${red.reason ?? ''}`);
    ok(red.pr === 50549, 'incident names originating PR');
    ok(red.incidentId === `main-typecheck:${RED_HEAD}`, 'one incident is opened');
    ok(red.commit === RED_HEAD && red.line.startsWith('[main-typecheck]'), 'U1 synthetic event entered the real main typecheck entrypoint');
    const redState = JSON.parse(readFileSync(statePath, 'utf8')) as { commits: Record<string, { commit?: string; line?: string }> };
    ok(lines.length === 1 && lines[0] === red.line && redState.commits[RED_HEAD]?.commit === RED_HEAD && redState.commits[RED_HEAD]?.line === red.line, 'U1 synthetic event uses the production cycle output and ledger, not shadow mode');
    ok(red.diagnostics.some((diagnostic) => diagnostic.file.includes('page.ts')), 'real compiler reported source file');
    ok(run(RED_HEAD).reused === true, 'same commit is not checked twice');
    ok(builds === 1, 'replay did not repeat the build');
    writeFileSync(join(pwa, 'src/page.ts'), "const environment: ProcessEnv = { NODE_ENV: 'production' };\n");
    const clean = run(CLEAN_HEAD);
    ok(clean.status === 'pass', `error-free control must pass, got ${clean.status}: ${clean.reason ?? ''}`);
    ok(clean.incidentId === null, 'error-free control opens zero incidents');
    const unavailable = run(UNMEASURED_HEAD, { ran: false, why: 'next build timed out' });
    // @ts-expect-error Deliberately assert both the expected status and that it is not green.
    ok(unavailable.status === 'unmeasured' && unavailable.status !== 'pass', 'E1 unable-to-measure input remains unmeasured and never becomes green');
    const ledger = JSON.parse(readFileSync(statePath, 'utf8')) as { incidents: Array<{ id?: string; commit?: string; pr?: number | null }> };
    const linkedIncident = ledger.incidents.find((incident) => incident.id === red.incidentId);
    ok(red.status === 'fail' && red.pr === 50549 && red.incidentId === `main-typecheck:${RED_HEAD}` && linkedIncident?.commit === RED_HEAD && linkedIncident?.pr === 50549 && clean.status === 'pass' && clean.incidentId === null && ledger.incidents.length === 1, 'C1 missing NODE_ENV opens one ledger incident linked to PR 50549 and clean input opens zero');
    ok(ledger.incidents.length === 1, 'control did not add an incident');
    // The cycle's log callback mutated this array since the earlier length check.
    lines.length = Number(lines.length);
    ok(lines.length === 3, 'one result line per checked commit');
    return { ok: true };
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-61970-PROOF',
  title: 'The main web typecheck reports errors and preserves a clean control',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}, {
  id: 'GOAL-LAND-REPAIR-62051-PROOF',
  title: 'An occupied typecheck cycle remains unmeasured',
  async run({ universeRoot: parentRoot }) {
    mkdirSync(parentRoot, { recursive: true });
    const root = mkdtempSync(join(parentRoot, 'typecheck-lock-proof-'));
    try {
      const statePath = join(root, 'ledger.json');
      writeFileSync(`${statePath}.lock`, 'occupied');
      let builds = 0;
      const result = runMainTypecheckCycle({
        cwd: root, statePath, head: () => 'd'.repeat(40), isHeadquarters: () => false,
        buildPwa: () => { builds++; return { out: '', ran: true }; }, log: () => {},
      });
      ok(result.status === 'unmeasured');
      ok(result.reason === 'cycle-in-progress');
      ok(builds === 0);
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
