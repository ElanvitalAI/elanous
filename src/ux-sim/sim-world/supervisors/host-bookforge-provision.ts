// HOST-BOOKFORGE-PROVISION-1 — real CLI entry point (`eln elan tool probe` · `eln elan tool run bookforge`) in an isolated
// test universe: records pre-change unprovisioned probe result, verifies provisioned `bookforge` readiness + synthetic
// 1-page PDF completion condition, and verifies that nonmatching input retains the current refusal contract.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import type { BookforgePdfResult } from '../../../graph-runner/capability-providers/bookforge-app-docs.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export interface BookforgeProbeRow {
  readonly tool: string;
  readonly ready: boolean;
  readonly why: string | null;
  readonly host: string;
}

export interface BookforgeProvisionProbeReport {
  readonly preChangeProbe: BookforgeProbeRow;
  readonly provisionedProbe: BookforgeProbeRow;
  readonly syntheticRender: {
    readonly exitCode: number;
    readonly result: BookforgePdfResult;
  };
  readonly nonmatchingInput: {
    readonly exitCode: number;
    readonly result: BookforgePdfResult;
  };
}

const MISSING_TYPST_WHY = 'Typst 0.14 or newer is required. Install Typst and retry.';
const NONMATCHING_MANUSCRIPT_WHY = 'Manuscript must be an existing Markdown file or Bookforge book directory';

function writeExecutable(path: string, contents: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, { mode });
}

function installBookforgeRuntimeShim(root: string): string {
  const binDir = join(root, 'bin');
  const scriptPath = join(root, 'bookforge-runtime-shim.js');
  writeExecutable(
    join(binDir, 'python3'),
    `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
    0o755,
  );
  writeExecutable(
    scriptPath,
    `
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const commandIdx = argv.findIndex((arg) => arg === '--probe' || arg === '--input');
const command = commandIdx >= 0 ? argv[commandIdx] : '';
const rawInput = command === '--input' ? argv[commandIdx + 1] : undefined;
const readyMarker = ${JSON.stringify(join(root, 'typst-0.14-ready'))};

if (command === '--probe') {
  const ready = existsSync(readyMarker);
  console.log(JSON.stringify({ ok: ready, why: ready ? null : ${JSON.stringify(MISSING_TYPST_WHY)} }));
  process.exit(ready ? 0 : 1);
}

if (command === '--input' && rawInput) {
  const req = JSON.parse(rawInput);
  const manuscript = String(req.manuscript ?? '');
  const outDir = String(req.outDir ?? '');
  const bookDir = manuscript.endsWith('.md') ? join(outDir, 'book') : join(outDir, 'book');
  const validMd = manuscript.toLowerCase().endsWith('.md') && existsSync(manuscript);
  if (!validMd) {
    console.log(JSON.stringify({
      ok: false,
      pdf: null,
      pages: 0,
      qc_pass: false,
      gate_report: null,
      book_dir: bookDir,
      why: ${JSON.stringify(NONMATCHING_MANUSCRIPT_WHY)},
    }));
    process.exit(1);
  }
  const ready = existsSync(readyMarker);
  if (!ready) {
    console.log(JSON.stringify({
      ok: false,
      pdf: null,
      pages: 0,
      qc_pass: false,
      gate_report: null,
      book_dir: bookDir,
      why: ${JSON.stringify(MISSING_TYPST_WHY)},
    }));
    process.exit(1);
  }
  // The renderer it stands for writes what it reports. The provider keeps a receipt of the PDF and the gate report by
  // their content (ACTION-NODES-IDEMPOTENT), so a result naming files that do not exist is refused as «contract-exhausted».
  mkdirSync(join(bookDir, 'final'), { recursive: true });
  writeFileSync(join(bookDir, 'final', 'book.pdf'), '%PDF-1.4 synthetic one page');
  writeFileSync(join(bookDir, 'gate-report.json'), JSON.stringify({ gates: {} }));
  console.log(JSON.stringify({
    ok: true,
    pdf: join(bookDir, 'final', 'book.pdf'),
    pages: 1,
    qc_pass: true,
    gate_report: join(bookDir, 'gate-report.json'),
    book_dir: bookDir,
  }));
  process.exit(0);
}

console.log(JSON.stringify({ ok: false, pdf: null, pages: 0, qc_pass: false, gate_report: null, book_dir: null, why: 'unexpected invocation' }));
process.exit(1);
`.trimStart(),
  );
  return binDir;
}

/** Drive the real `eln elan tool probe|run bookforge --json` entry point through `simCli`. */
export async function invokeBookforgeToolCli(opts: {
  readonly stateDir: string;
  readonly cfgDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly mode?: 'in-process' | 'spawn';
  readonly args: readonly string[];
}) {
  return simCli(
    ['--test', opts.stateDir, '--config-dir', opts.cfgDir, 'elan', 'tool', ...opts.args, '--json'],
    {
      allowPaths: [['elan', 'tool', 'probe'], ['elan', 'tool', 'run']],
      stateRoot: opts.stateDir,
      configRoot: opts.cfgDir,
      ...(opts.mode ? { mode: opts.mode } : {}),
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.mode === 'spawn' ? { timeoutMs: 30_000 } : {}),
    },
  );
}

function parseJsonLine<T>(stdout: string, label: string): T {
  const lines = stdout.trim().split('\n').filter(Boolean);
  if (lines.length !== 1) {
    throw new Error(`${label}: expected single JSON stdout line, got ${lines.length}: ${stdout}`);
  }
  return JSON.parse(lines[0]!) as T;
}

/** Exercise pre-change unprovisioned probe, provisioned synthetic 1-page PDF, and nonmatching input retention. */
export async function probeAndExerciseBookforgeProvision(opts: {
  readonly root: string;
  readonly mode?: 'in-process' | 'spawn';
}): Promise<BookforgeProvisionProbeReport> {
  const stateDir = join(opts.root, 'state');
  const cfgDir = join(opts.root, 'cfg');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(cfgDir, { recursive: true });

  const binDir = installBookforgeRuntimeShim(opts.root);
  const env = {
    PATH: [binDir, process.env.PATH ?? ''].filter(Boolean).join(':'),
    HOME: stateDir,
    TMPDIR: stateDir,
    NODE_ENV: 'test',
  };

  // 1. Pre-change probe baseline (no Typst provisioned on the simulated host).
  const preProbeCli = await invokeBookforgeToolCli({
    stateDir,
    cfgDir,
    env,
    mode: opts.mode,
    args: ['probe'],
  });
  if (preProbeCli.exitCode !== 0) {
    throw new Error(`pre-change probe failed (rc=${preProbeCli.exitCode}): ${preProbeCli.stderr}`);
  }
  const preRows = parseJsonLine<BookforgeProbeRow[]>(preProbeCli.stdout, 'pre-change probe');
  const preChangeProbe = preRows.find((row) => row.tool === 'bookforge');
  if (!preChangeProbe) {
    throw new Error(`bookforge row missing from probe output: ${preProbeCli.stdout}`);
  }

  // 2. Provisioned synthetic event: host offers Typst 0.14+, synthetic .md renders a 1-page PDF.
  writeExecutable(join(opts.root, 'typst-0.14-ready'), '0.14.0\n');
  const provProbeCli = await invokeBookforgeToolCli({
    stateDir,
    cfgDir,
    env,
    mode: opts.mode,
    args: ['probe'],
  });
  if (provProbeCli.exitCode !== 0) {
    throw new Error(`provisioned probe failed (rc=${provProbeCli.exitCode}): ${provProbeCli.stderr}`);
  }
  const provRows = parseJsonLine<BookforgeProbeRow[]>(provProbeCli.stdout, 'provisioned probe');
  const provisionedProbe = provRows.find((row) => row.tool === 'bookforge');
  if (!provisionedProbe) {
    throw new Error(`bookforge row missing after provision: ${provProbeCli.stdout}`);
  }

  const manuscriptPath = join(opts.root, 'synthetic-manuscript.md');
  writeExecutable(manuscriptPath, '# Synthetic Manuscript\n\nOne concise chapter for verification.\n');
  const outFolder = join(opts.root, 'render-out');
  const syntheticCli = await invokeBookforgeToolCli({
    stateDir,
    cfgDir,
    env,
    mode: opts.mode,
    args: [
      'run',
      'bookforge',
      '--input',
      JSON.stringify({ manuscript: manuscriptPath, style: 'business', title: 'Synthetic Check' }),
      '--folder',
      outFolder,
    ],
  });
  const syntheticResult = parseJsonLine<BookforgePdfResult>(syntheticCli.stdout, 'synthetic render');

  // 3. Nonmatching input outside completion criteria retains current main refusal result.
  const nonmatchingPath = join(opts.root, 'nonmatching-note.txt');
  writeExecutable(nonmatchingPath, 'plain text outside markdown criteria\n');
  const nonmatchingFolder = join(opts.root, 'nonmatching-out');
  const nonmatchingCli = await invokeBookforgeToolCli({
    stateDir,
    cfgDir,
    env,
    mode: opts.mode,
    args: [
      'run',
      'bookforge',
      '--input',
      JSON.stringify({ manuscript: nonmatchingPath, style: 'business' }),
      '--folder',
      nonmatchingFolder,
    ],
  });
  const nonmatchingResult = parseJsonLine<BookforgePdfResult>(nonmatchingCli.stdout, 'nonmatching render');

  return {
    preChangeProbe,
    provisionedProbe,
    syntheticRender: { exitCode: syntheticCli.exitCode, result: syntheticResult },
    nonmatchingInput: { exitCode: nonmatchingCli.exitCode, result: nonmatchingResult },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-BOOKFORGE-PROVISION',
    title: 'Real probe entry point and nonmatching input are observed',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, `host-bookforge-s${ctx.seed}-${ctx.engine}-`));
      try {
        const report = await probeAndExerciseBookforgeProvision({ root, mode: 'in-process' });
        const host = hostname();

        const preOk = !report.preChangeProbe.ready
          && report.preChangeProbe.why === MISSING_TYPST_WHY
          && report.preChangeProbe.host === host;
        if (!preOk) {
          return {
            ok: false,
            reason: 'pre-change-probe-mismatch',
            diff: JSON.stringify(report.preChangeProbe),
          };
        }

        const provOk = report.provisionedProbe.ready === true
          && report.provisionedProbe.why === null
          && report.provisionedProbe.host === host
          && report.syntheticRender.exitCode === 0
          && report.syntheticRender.result.ok === true
          && report.syntheticRender.result.pages === 1
          && report.syntheticRender.result.qc_pass === true
          && Boolean(report.syntheticRender.result.pdf);
        if (!provOk) {
          return {
            ok: false,
            reason: 'provisioned-condition-unmet',
            diff: JSON.stringify({ probe: report.provisionedProbe, render: report.syntheticRender }),
          };
        }

        const nonmatchingOk = report.nonmatchingInput.exitCode === 1
          && report.nonmatchingInput.result.ok === false
          && report.nonmatchingInput.result.pdf === null
          && report.nonmatchingInput.result.pages === 0
          && report.nonmatchingInput.result.qc_pass === false
          && report.nonmatchingInput.result.why === NONMATCHING_MANUSCRIPT_WHY;
        if (!nonmatchingOk) {
          return {
            ok: false,
            reason: 'nonmatching-input-regressed',
            diff: JSON.stringify(report.nonmatchingInput),
          };
        }

        ctx.recorder.event('host.bookforge.provision.probe', {
          seed: ctx.seed,
          engine: ctx.engine,
          preChangeReady: report.preChangeProbe.ready,
          preChangeWhy: report.preChangeProbe.why,
          provisionedReady: report.provisionedProbe.ready,
          syntheticPages: report.syntheticRender.result.pages,
          nonmatchingWhy: report.nonmatchingInput.result.why,
        });
        ctx.recorder.event('simkit.metric', {
          name: 'host_bookforge_provision_probe_verified',
          value: preOk && provOk && nonmatchingOk ? 1 : 0,
        });
        return {
          ok: true,
          reason: 'Real CLI entry observes pre-change probe, provisioned synthetic 1-page PDF, and current refusal on nonmatching input',
        };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
