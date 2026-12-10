// TOOL-BOOKFORGE-WRAP-1 — Real CLI baseline reproduction for C1 and E1 using isolated --config-dir.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { skillTools } from '../../../kit/skill-tool/declarations.js';
import { simCli } from '../../in-process-cli.js';

const REPO = resolve(import.meta.dir, '../../../..');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRoot(): string {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const dir = realpathSync(mkdtempSync(join(base, 'tool-bookforge-wrap-1-')));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, 'utf8');
  chmodSync(file, 0o755);
}

function setupBookforgeFixture() {
  const root = makeRoot();
  const binDir = join(root, 'bin');
  const traceFile = join(root, 'renderer-calls.jsonl');
  const readyFlag = join(root, 'typst-ready');
  const manuscriptPath = join(root, 'synthetic-manuscript.md');
  const folder = join(root, 'output');
  const bookDir = join(folder, 'book');
  writeFileSync(manuscriptPath, '# Synthetic Manuscript\n\nChapter 1.\n', 'utf8');

  writeExecutable(
    join(binDir, 'python3'),
    `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'python-boundary.js')}" "$@"\n`,
  );
  writeFileSync(
    join(root, 'python-boundary.js'),
    `
      import assert from 'node:assert/strict';
      import { appendFileSync, existsSync } from 'node:fs';
      import { join } from 'node:path';
      const [switchArg, picker, renderer, command, json] = process.argv.slice(2);
      assert.equal(switchArg, '-c');
      assert.match(picker, /Python 3\\.10/);
      assert.ok(renderer.endsWith('/skills/bookforge/render_manuscript.py'));
      const readyPath = ${JSON.stringify(readyFlag)};
      const tracePath = ${JSON.stringify(traceFile)};
      if (command === '--probe') {
        const ready = existsSync(readyPath);
        console.log(JSON.stringify({ ok: ready, why: ready ? null : 'Typst 0.14 or newer is required.' }));
        process.exit(ready ? 0 : 1);
      }
      assert.equal(command, '--input');
      const request = JSON.parse(json);
      appendFileSync(tracePath, JSON.stringify(request) + '\\n');
      const outBookDir = request.manuscript.endsWith('.md') ? join(request.outDir, 'book') : request.manuscript;
      const ok = request.title !== 'Fail QC';
      console.log(JSON.stringify({
        ok,
        pdf: ok ? join(outBookDir, 'final', 'book.pdf') : null,
        pages: ok ? 3 : 0,
        qc_pass: ok,
        gate_report: join(outBookDir, 'gate-report.json'),
        book_dir: outBookDir,
        ...(!ok ? { why: 'Bookforge QC failed. Failing gates: G06, G12' } : {}),
      }));
      process.exit(ok ? 0 : 1);
    `,
    'utf8',
  );

  const env = {
    PATH: [binDir, process.env.PATH ?? ''].filter(Boolean).join(':'),
    HOME: root,
    TMPDIR: root,
    NODE_ENV: 'test',
  };

  const runToolCli = async (args: readonly string[]) => {
    const res = await simCli(['--config-dir', root, 'elan', 'tool', ...args, '--json'], {
      mode: 'spawn',
      stateRoot: root,
      configRoot: root,
      env,
      allowPaths: [['elan', 'tool']],
    });
    const lines = res.stdout.trim().split('\n').filter(Boolean);
    expect(lines.length === 1).toBe(true);
    return { exitCode: res.exitCode, body: JSON.parse(lines[0]!) };
  };

  return { root, traceFile, readyFlag, manuscriptPath, folder, bookDir, runToolCli };
}

describe('TOOL-BOOKFORGE-WRAP-1 real CLI baseline reproduction (C1 and E1)', () => {
  test('C1 probe: reports typst requirement when unready and ready once prepared', async () => {
    const { readyFlag, runToolCli } = setupBookforgeFixture();

    const coldProbe = await runToolCli(['probe']);
    expect(coldProbe.exitCode).toBe(0);
    expect(
      (coldProbe.body as Array<{ tool: string; ready: boolean; why: string | null }>).find(
        (row) => row.tool === 'bookforge',
      ),
    ).toMatchObject({ tool: 'bookforge', ready: false, why: 'Typst 0.14 or newer is required.' });

    writeFileSync(readyFlag, 'ready\n', 'utf8');
    const readyProbe = await runToolCli(['probe']);
    expect(readyProbe.exitCode).toBe(0);
    expect(
      (readyProbe.body as Array<{ tool: string; ready: boolean; why: string | null }>).find(
        (row) => row.tool === 'bookforge',
      ),
    ).toMatchObject({ tool: 'bookforge', ready: true, why: null });
  });

  test('C1 run: synthetic manuscript produces one PDF descriptor via bookforge.pdf@1', async () => {
    const { traceFile, readyFlag, manuscriptPath, folder, bookDir, runToolCli } = setupBookforgeFixture();
    writeFileSync(readyFlag, 'ready\n', 'utf8');

    const validInput = { manuscript: manuscriptPath, style: 'business', series: 'Proposal Library' };
    const expectedOk = {
      ok: true,
      pdf: join(bookDir, 'final', 'book.pdf'),
      pages: 3,
      qc_pass: true,
      gate_report: join(bookDir, 'gate-report.json'),
      book_dir: bookDir,
    };

    const validRun = await runToolCli(['run', 'bookforge', '--input', JSON.stringify(validInput), '--folder', folder]);
    expect(validRun).toEqual({ exitCode: 0, body: expectedOk });
    expect(readFileSync(traceFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      { ...validInput, outDir: folder },
    ]);
  });

  test('E1 out-of-contract: disallowed extra fields, unknown tool, and failing QC match baseline', async () => {
    const { traceFile, readyFlag, manuscriptPath, folder, bookDir, runToolCli } = setupBookforgeFixture();
    writeFileSync(readyFlag, 'ready\n', 'utf8');

    const baseInput = { manuscript: manuscriptPath, style: 'business', series: 'Proposal Library' };

    const invalidInputRun = await runToolCli([
      'run',
      'bookforge',
      '--input',
      JSON.stringify({ ...baseInput, book_dir: bookDir }),
      '--folder',
      folder,
    ]);
    expect(invalidInputRun.exitCode).toBe(1);
    expect(invalidInputRun.body).toMatchObject({
      ok: false,
      pdf: null,
      qc_pass: false,
      why: 'Input does not match tool schema',
    });
    expect(existsSync(traceFile)).toBe(false);

    const unknownToolRun = await runToolCli([
      'run',
      'nonexistent-tool-name',
      '--input',
      JSON.stringify(baseInput),
      '--folder',
      folder,
    ]);
    expect(unknownToolRun.exitCode).toBe(1);
    expect(unknownToolRun.body).toEqual({ error: 'Unknown skill tool' });
    expect(existsSync(traceFile)).toBe(false);

    const failingInput = { ...baseInput, title: 'Fail QC' };
    const failingRun = await runToolCli([
      'run',
      'bookforge',
      '--input',
      JSON.stringify(failingInput),
      '--folder',
      folder,
    ]);
    expect(failingRun).toEqual({
      exitCode: 1,
      body: {
        ok: false,
        pdf: null,
        pages: 0,
        qc_pass: false,
        gate_report: join(bookDir, 'gate-report.json'),
        book_dir: bookDir,
        why: 'Bookforge QC failed. Failing gates: G06, G12',
      },
    });
    expect(readFileSync(traceFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      { ...failingInput, outDir: folder },
    ]);
  });

  test('baseline declaration and supervisor shard state before TOOL-BOOKFORGE-WRAP-2/3', () => {
    const root = makeRoot();
    const bookforge = skillTools(root).tools.get('bookforge');
    expect(bookforge).toBeDefined();
    expect('adapter' in bookforge!.tool && bookforge!.tool.adapter.aiTool).toBe('bookforge_pdf');
    expect(existsSync(join(REPO, 'graphs/tools/bookforge.tool.yaml'))).toBe(true);
    expect(readFileSync(join(REPO, 'src/ux-sim/worlds/packs/elan/skill-tool.yaml'), 'utf8')).toContain(
      'TOOL-BOOKFORGE-WRAP',
    );
    expect(existsSync(join(REPO, 'src/ux-sim/worlds/packs/supervisors/tool-bookforge-wrap.yaml'))).toBe(false);
    expect(existsSync(join(REPO, 'src/ux-sim/worlds/expect/supervisors/tool-bookforge-wrap.json'))).toBe(false);
  });
});
