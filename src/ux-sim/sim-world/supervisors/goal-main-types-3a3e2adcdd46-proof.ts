import ts from 'typescript';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { trainBundleLine } from '../../../fed-state/fed-cli.js';
import { simWorldScenarios as trainScenarios } from './LAND-TRAIN-BATCH-ZERO.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPORTED_FILES = [
  'src/fed-state/fed-cli.ts',
  'src/hq/load-top3-repeat.test.ts',
  'src/hq/op-ceo-tick-overload-door-1.test.ts',
  'src/judge-butler/elan-gap-judge-butler-01a155674f8a7caa.test.ts',
] as const;

function reportedTypeErrors(): string[] {
  const root = resolve(import.meta.dir, '../../../..');
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) return [`tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`];
  const options = config.config.compilerOptions;
  const expectedOptions = {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', jsx: 'react-jsx',
    paths: { '@/*': ['./apps/pwa/src/*'] }, esModuleInterop: true, strict: true,
    outDir: 'dist', rootDir: '.', declaration: true, skipLibCheck: true, types: ['bun-types'],
  };
  if (JSON.stringify(options) !== JSON.stringify(expectedOptions)) return [`compiler options expected ${JSON.stringify(expectedOptions)}, observed ${JSON.stringify(options)}`];
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length) return parsed.errors.map(d => `tsconfig: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  const roots = REPORTED_FILES.map(file => resolve(root, file));
  const missing = roots.filter(file => !parsed.fileNames.includes(file));
  if (missing.length) return [`expected all four reported files in tsconfig; absent ${JSON.stringify(missing)}`];
  const program = ts.createProgram(roots, { ...parsed.options, noEmit: true });
  const errors: string[] = [];
  for (const [index, file] of roots.entries()) {
    const source = program.getSourceFile(file);
    if (!source) { errors.push(`${REPORTED_FILES[index]}: missing source`); continue; }
    const text = source.getFullText();
    if (/@ts-(?:ignore|expect-error|nocheck)\b|\bas\s+unknown\s+as\b/u.test(text)) errors.push(`${REPORTED_FILES[index]}: forbidden type escape`);
    const visit = (node: ts.Node): void => {
      if (node.kind === ts.SyntaxKind.AnyKeyword) errors.push(`${REPORTED_FILES[index]}: forbidden any at ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const diagnostic of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
      const line = diagnostic.start === undefined ? 0 : source.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
      errors.push(`${REPORTED_FILES[index]}:${line} TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    }
  }
  const types = program.getSourceFile(resolve(root, 'src/ux-sim/sim-world/types.ts'));
  const context = types?.statements.find((node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === 'SimWorldScenarioContext');
  const reader = context?.members.find(member => member.name && ts.isIdentifier(member.name) && member.name.text === 'readProduct');
  if (!reader || reader.getText(types).replace(/\s+/gu, ' ') !== 'readProduct(path: string): string;') {
    errors.push(`readProduct expected required (path: string) => string, observed ${reader && types ? reader.getText(types) : 'missing'}`);
  }
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-3A3E2ADCDD46-PROOF',
  title: 'Train supply verdict keeps its literal type and real KPI behavior',
  async run(ctx) {
    const path = 'src/fed-state/fed-cli.ts';
    const source = ts.createSourceFile(path, ctx.readProduct(path), ts.ScriptTarget.Latest, true);
    const diagnostics = reportedTypeErrors();
    if (diagnostics.length) return simWorldFailure(`expected 0 reported-file errors or escapes, observed ${diagnostics.length}: ${diagnostics.join('; ')}`);
    ctx.recorder.event('main-types.reported-diagnostics', { files: REPORTED_FILES, errors: diagnostics });
    const verdicts: ts.VariableDeclaration[] = [];
    function visit(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'supplyVerdict') verdicts.push(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (verdicts.length !== 1) return simWorldFailure(`expected one supply verdict declaration, observed ${verdicts.length}`);
    const annotation = verdicts[0]?.type;
    const literals = annotation && ts.isUnionTypeNode(annotation)
      ? annotation.types.flatMap(type => ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? [type.literal.text] : []).sort()
      : [];
    const expected = ['normal supply', 'supply starvation', 'unmeasured'];
    if (JSON.stringify(literals) !== JSON.stringify(expected)) {
      return simWorldFailure(`supply verdict type expected ${JSON.stringify(expected)}, observed ${JSON.stringify(literals)}`);
    }
    const now = new Date('2026-12-19T06:00:00Z');
    const missingPath = join(ctx.universeRoot, 'missing-train.jsonl');
    const missing = trainBundleLine(now, 1, missingPath);
    if (missing !== null) return simWorldFailure('missing train ledger must not produce a measured verdict');
    const emptyPath = join(ctx.universeRoot, 'empty-train.jsonl');
    writeFileSync(emptyPath, '');
    const empty = trainBundleLine(now, 1, emptyPath);
    if (!empty || empty.kpi.supplyVerdict !== 'unmeasured' || empty.kpi.flow.takes !== 0) {
      return simWorldFailure(`empty train ledger expected 0 takes and unmeasured, observed ${JSON.stringify(empty?.kpi ?? null)}`);
    }
    const train = trainScenarios.find(scene => scene.id === 'LAND-TRAIN-BATCH-ZERO');
    if (!train) return simWorldFailure('expected the real land-train scene, observed missing');
    const outcome = await train.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('main-types.train-proof', { literals, train: 'pass' });
    return { ok: true };
  },
}];
