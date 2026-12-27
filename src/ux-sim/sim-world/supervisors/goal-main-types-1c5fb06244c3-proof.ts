import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as hqChecks } from '../fleet/GRID-GREEN-HQ-CHECKS.js';
import { chunkOf } from '../fleet/grid-borrows.js';
import { carryOnce } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { checkMainTypes, mainTypesPath } from '../../../land-graph/train/main-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RECOVERY_TYPE_FILES = ['src/kit/grid/green-chunk.ts', 'src/kit/grid/green-recheck.ts'] as const;
const WORKAROUND_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'explicit any', re: /(?:^|[^\w$])any(?![\w$])/u },
  { label: 'as unknown as', re: /\bas\s+unknown\s+as\b/u },
  { label: '@ts-ignore', re: /@ts-ignore/u },
  { label: '@ts-expect-error', re: /@ts-expect-error/u },
  { label: '@ts-nocheck', re: /@ts-nocheck/u },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-1C5FB06244C3-PROOF',
  title: 'Recovery type repairs preserve real grid checks',
  async run(ctx) {
    try {
      const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
      assert.equal(config.error, undefined, config.error ? ts.flattenDiagnosticMessageText(config.error.messageText, '\n') : '');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
      assert.equal(parsed.errors.length, 0, `tsconfig parse errors: ${parsed.errors.length}`);
      assert.equal(parsed.options.strict, true, `expected tsconfig strict=true, observed ${String(parsed.options.strict)}`);
      assert.equal(parsed.options.target, ts.ScriptTarget.ES2022, `expected tsconfig target=ES2022, observed ${String(parsed.options.target)}`);

      for (const file of RECOVERY_TYPE_FILES) {
        const text = readFileSync(file, 'utf8');
        for (const { label, re } of WORKAROUND_PATTERNS) {
          assert.equal(re.test(text), false, `${file}: expected no ${label} workaround`);
        }
      }

      const roots = RECOVERY_TYPE_FILES.map(file => path.resolve(file));
      const program = ts.createProgram(roots, { ...parsed.options, noEmit: true, incremental: false, composite: false });
      const diagnostics = roots.flatMap(file => {
        const source = program.getSourceFile(file);
        assert.ok(source, `Cannot read ${file} in TypeScript program`);
        return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      });
      const host: ts.FormatDiagnosticsHost = {

        getCurrentDirectory: () => process.cwd(),
        getCanonicalFileName: name => name,
        getNewLine: () => '\n',

      };
      const recoveryRoot = path.join(ctx.universeRoot, 'reported-main-types');
      const reportedLine = 'Main has type errors in src/kit/grid/green-chunk.ts, src/kit/grid/green-recheck.ts';
      const reportedRef = 'main-types:1C5FB06244C3';
      const recoveryHead = 'a'.repeat(40);
      const recoveryNow = new Date('2026-12-24T00:00:00Z');
      await submitFailure(reportedLine, {
        kind: 'loop', ref: reportedRef, by: 'TRAIN-MANAGER', head: recoveryHead,
      }, recoveryRoot, +recoveryNow);
      const reported = failures(recoveryRoot).filter(row => row.ref === reportedRef && row.closed === undefined);
      assert.equal(reported.length, 1, `expected one reported main-types failure, observed ${reported.length}`);
      assert.equal(reported[0]?.line, reportedLine);

      const measuredErrors = diagnostics.map(diagnostic => {
        const file = diagnostic.file ? path.relative(process.cwd(), diagnostic.file.fileName).split(path.sep).join('/') : '';
        return `${file}: error TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;
      });
      const verdict = await checkMainTypes(recoveryRoot, recoveryHead, {
        clock: () => recoveryNow,
        lands: () => [],
        check: async () => ({ errors: measuredErrors, host: 'sim-server' }),
      });
      assert.equal(verdict, 'same', `expected a measured main-types round, observed ${verdict}`);
      const measuredState = JSON.parse(readFileSync(mainTypesPath(recoveryRoot), 'utf8')) as { errors: string[] };
      assert.deepEqual(measuredState.errors, [], `expected no reported-file type errors, observed ${JSON.stringify(measuredState.errors)}`);
      assert.equal(
        diagnostics.length,
        0,
        `expected 0 TypeScript diagnostics in ${RECOVERY_TYPE_FILES.join(', ')}, observed ${diagnostics.length}:\n${ts.formatDiagnostics(diagnostics, host)}`,
      );
      const c = await chunkOf(ctx.universeRoot, 'unread-recovery', { pieces: 1, hosts: 1, want: 0 });
      const envelope = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } };
      const id = envelopeId(envelope), head = 'a'.repeat(40);
      Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [envelope] } });
      const answers: unknown[] = [];
      let proposalsSaved = 0;
      Object.assign(c.carry, {
        look: () => ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }),
        keep: () => ({ ok: true }),
        measured: () => null,
        lendCheck: async () => [], startCheck: () => false, readCheck: () => null,
        saveProposals: () => { proposalsSaved++; return true; },
        put: (_host: string, _dir: string, name: string, value: unknown) => { if (name === `kept/${id}.json`) answers.push(value); return true; },
      });
      const first = await carryOnce(c.book, c.carry);
      const second = await carryOnce(c.book, c.carry);
      assert.equal(first.note, 'measurement could not be read');
      assert.equal(second.note, 'measurement could not be read');
      assert.deepEqual(answers, [], 'unread measurement must not produce a passed answer');
      assert.deepEqual(c.book.done, [], 'unread measurement must not be recorded done');
      assert.equal(proposalsSaved, 0, 'unread measurement must not save passing proposals');
      const scenario = hqChecks[0];
      assert.ok(scenario, 'HQ check scene exists');
      const result = await scenario.run(ctx);
      assert.equal(result.ok, true, result.ok ? '' : `HQ check: ${result.reason} ${result.diff}`);
      ctx.recorder.event('recovery.type-repair', { lookup: 'ES2022', absent: 'explicit', recovery: 'checked' });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('recovery type repair failed', String(error));
    }
  },
}];
