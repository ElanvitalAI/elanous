import { Database } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { EventRuleRefused, EventRuleStore } from '../../../event-rules/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const hasAnyKeyword = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.AnyKeyword || ts.forEachChild(node, hasAnyKeyword) === true;

const compileDiagnostics = (filePath: string, options: ts.CompilerOptions): readonly ts.Diagnostic[] => {
  const program = ts.createProgram([filePath], options);
  const sourceFile = program.getSourceFile(filePath);
  if (!sourceFile) throw new Error(`unreadable source file: ${filePath}`);
  return ts.getPreEmitDiagnostics(program, sourceFile).filter(d => d.file?.fileName === filePath);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-515B81723526-PROOF',
  title: 'Event rule late settings retain safe numeric types',
  async run(ctx) {
    const file = resolve('src/event-rules/more/late.ts');
    const tsconfigPath = resolve('tsconfig.json');
    const configRaw = ts.readConfigFile(tsconfigPath, path => readFileSync(path, 'utf8'));
    if (configRaw.error) return simWorldFailure('tsconfig.json could not be read');
    const parsedConfig = ts.parseJsonConfigFileContent(configRaw.config, ts.sys, resolve('.'));
    const options: ts.CompilerOptions = { ...parsedConfig.options, noEmit: true };

    const sourceText = readFileSync(file, 'utf8');
    const sourceAst = ts.createSourceFile(file, sourceText, ts.ScriptTarget.ESNext, true);
    const diagnostics = compileDiagnostics(file, options);
    const c1Violations: string[] = [];
    if (options.strict !== true) c1Violations.push('compiler strict mode disabled');
    if (diagnostics.length !== 0) c1Violations.push(`diagnostics=${diagnostics.map(d => `TS${d.code}`).join(',')}`);
    if (hasAnyKeyword(sourceAst)) c1Violations.push('uses any');
    if (sourceText.includes('as unknown as')) c1Violations.push('uses as unknown as');
    if (/@ts-ignore|@ts-expect-error|@ts-nocheck/.test(sourceText)) c1Violations.push('uses ts-ignore');
    if (!sourceText.includes('export type RuleMore = Readonly<{ late?: number }>;')) c1Violations.push('RuleMore type weakened');
    if (c1Violations.length !== 0) return simWorldFailure(`C1 violations: ${c1Violations.join('; ')}`);

    const copyPath = join(ctx.universeRoot, 'late-copy.ts');
    const unrepairedText = sourceText
      .replace("typeof value.late !== 'number' || ", '')
      .replace("typeof parsed.late === 'number' && ", '');
    writeFileSync(copyPath, unrepairedText, 'utf8');
    const unrepairedCodes = compileDiagnostics(copyPath, options).map(d => d.code);
    const w2FailedWithoutRepair = unrepairedCodes.includes(18047) && unrepairedCodes.includes(2322) && unrepairedCodes.includes(2365);
    writeFileSync(copyPath, sourceText, 'utf8');
    const restoredDiags = compileDiagnostics(copyPath, options);
    if (!w2FailedWithoutRepair || restoredDiags.length !== 0) return simWorldFailure(`W2 remove/restore check failed: without=${unrepairedCodes.join(',')} restored=${restoredDiags.length}`);

    let fakeNow = 1_700_000_000_000;
    const storeDir = join(ctx.universeRoot, 'event-rules');
    const store = new EventRuleStore(storeDir, () => fakeNow);
    try {
      const input = { name: 'Notice', trigger: 'server', action: 'notify' } as const;
      const rule = store.add({ ...input, more: { late: 3 } }).rule;
      let refusedCount = 0;
      for (const late of [null, '3', {}, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        try { store.add({ ...input, more: { late } }); return simWorldFailure(`invalid late accepted: ${JSON.stringify(late)}`); }
        catch (error) { if (!(error instanceof EventRuleRefused) || error.why !== 'more') throw error; refusedCount += 1; }
      }
      const validAddLate = store.rule(rule.id)?.more.late;
      const db = new Database(join(storeDir, 'event-rules.sqlite'));
      try {
        db.query('UPDATE rules SET more = ? WHERE id = ?').run('{"late":null}', rule.id);
      } finally { db.close(); }
      const nullReadLate = store.rule(rule.id)?.more.late;
      const db2 = new Database(join(storeDir, 'event-rules.sqlite'));
      try {
        db2.query('UPDATE rules SET more = ? WHERE id = ?').run('{"late":5}', rule.id);
      } finally { db2.close(); }
      const validReadLate = store.rule(rule.id)?.more.late;
      if (validAddLate !== 3 || refusedCount !== 7 || nullReadLate !== undefined || validReadLate !== 5) return simWorldFailure(`W1 store path mismatch: validAdd=${validAddLate} refused=${refusedCount} nullRead=${nullReadLate} validRead=${validReadLate}`);
      ctx.recorder.event('late-rule', { validAddLate, refusedCount, nullReadLate: nullReadLate ?? null, validReadLate, diagnostics: diagnostics.length });
      return { ok: true };
    } finally { store.close(); }
  },
}];
