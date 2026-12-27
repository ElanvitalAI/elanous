import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Command, Option } from 'commander';
import ts from 'typescript';
import { firstRunPolicy } from '../apps/desktop/src/first-run-setup.js';
import { parseWorldPolicy } from '../src/browser-world/policy.js';
import { program } from '../src/index.js';

// Copy only syntax from the real tree. Never invoke a command, hook or option callback in a ratchet.
function syntax(source: Command): Command {
  const cmd = new Command(source.name()).aliases(source.aliases()).exitOverride()
    .configureOutput({ writeErr() {}, writeOut() {} }).allowExcessArguments(false);
  for (const o of source.options) cmd.addOption(new Option(o.flags).makeOptionMandatory(o.mandatory));
  for (const arg of source.registeredArguments) cmd.addArgument(arg);
  for (const child of source.commands) cmd.addCommand(syntax(child));
  if (Reflect.get(source, '_actionHandler')) cmd.action(() => {});
  return cmd;
}

function desktopArgs() {
  const p = firstRunPolicy();
  const rows: (readonly string[])[] = [p.register.darwin, p.register.linux, p.shellKeys.listArgs,
    [...p.shellKeys.importArgs, 'KEY'], p.vault!.statusArgs, p.signIn.args, p.signIn.againArgs, [...p.signIn.args, 'service']];
  for (const verb of parseWorldPolicy().verbs) if (verb.via === 'cli') rows.push(verb.argv);
  const backups: string[][] = [];
  let wrapper: string[] | undefined;
  for (const path of [...new Bun.Glob('apps/desktop/src/**/*.ts').scanSync('.'), 'src/browser-world/bridge.ts']) {
    if (/\.(fixture|test)\.ts$/.test(path)) continue;
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(n: ts.Node) {
      if (ts.isArrayLiteralExpression(n) && n.elements.length) {
        let parent = n.parent;
        while (ts.isConditionalExpression(parent) || ts.isAsExpression(parent)) parent = parent.parent;
        const call = ts.isCallExpression(parent) ? parent.expression.getText(file).split('.').pop() : '';
        const bin = ts.isCallExpression(parent) ? parent.arguments[0]?.getText(file) : '';
        // These are process-management commands, not desktop CLI argv. Keep the contract focused on
        // arrays that can enter the real Commander program rather than treating `ps` flags as roots.
        // Process-management argv (for example macOS `ps`) does not enter Commander.
        // Keep this contract limited to arrays that can be desktop CLI argv.
        if (call === 'run' && (bin?.includes('schtasks.exe') || path === 'apps/desktop/src/service-recovery.ts'
          || path === 'apps/desktop/src/skydive-trial-process.ts')) return;
        const first = n.elements[0]!;
        const root = ts.isStringLiteral(first) ? first.text : '';
        if (root && (['cli', 'runCli', 'transferCli', 'backupCli', 'run'].includes(call ?? '')
          || (['execFile', 'spawn', 'spawnSync', 'execFileSync'].includes(call ?? '') && /^(bin|policy\.cli\.bin|['"](eln|elanous)['"])$/.test(bin ?? ''))
          || (ts.isVariableDeclaration(parent) && parent.name.getText(file).endsWith('_ARGS')))) {
          const unwrap = (expr: ts.Expression): ts.Expression => ts.isParenthesizedExpression(expr) ? unwrap(expr.expression) : expr;
          const literalUnion = (expr: ts.Expression): string[] | null => {
            if (!ts.isIdentifier(expr)) return null;
            for (let cur: ts.Node | undefined = expr.parent; cur; cur = cur.parent) {
              if (ts.isFunctionLike(cur)) {
                const param = cur.parameters.find(p => ts.isIdentifier(p.name) && p.name.text === expr.text);
                if (param?.type && ts.isUnionTypeNode(param.type) && param.type.types.every(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))) {
                  return param.type.types.map(t => ((t as ts.LiteralTypeNode).literal as ts.StringLiteral).text);
                }
              }
            }
            return null;
          };
          const branchArgs = (expr: ts.Expression): string[] | null => {
            const inner = unwrap(expr);
            return ts.isArrayLiteralExpression(inner) ? inner.elements.map(el => ts.isStringLiteral(el) ? el.text : 'value') : null;
          };
          const args = n.elements.map(e => ts.isStringLiteral(e) ? e.text : 'value');
          const hasBranch = n.elements.some(e => (ts.isSpreadElement(e) && e.expression.getText(file).includes('?')) || (ts.isExpression(e) && literalUnion(e) !== null));
          if (call === 'backupCli') backups.push(args);
          else if (call === 'cli' && n.elements.some(e => e.getText(file) === '...args')) wrapper = args;
          else if (hasBranch) {
            let variants: string[][] = [[]];
            for (const e of n.elements) {
              if (ts.isSpreadElement(e) && e.expression.getText(file).includes('?')) {
                const cond = unwrap(e.expression);
                const t = ts.isConditionalExpression(cond) ? branchArgs(cond.whenTrue) : null;
                const f = ts.isConditionalExpression(cond) ? branchArgs(cond.whenFalse) : null;
                if (!t || !f) throw new Error('Unresolved argv in ' + path);
                variants = variants.flatMap(v => [[...v, ...t], [...v, ...f]]);
              } else {
                const union = ts.isExpression(e) ? literalUnion(e) : null;
                const tokens = union ?? [ts.isStringLiteral(e) ? e.text : 'value'];
                variants = variants.flatMap(v => tokens.map(tok => [...v, tok]));
              }
            }
            for (const v of variants) {
              const expanded = v[1] === 'value' ? ['--native', '--wsl'].map(m => [root, m, ...v.slice(2)]) : [v];
              rows.push(...expanded);
            }
          } else rows.push(args);
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(file);
  }
  if (!wrapper) throw new Error('Missing backup CLI wrapper');
  for (const argv of backups) rows.push(wrapper.flatMap(a => a === 'value' ? argv : [a]));
  return rows;
}

test('desktop argv resolves against the real Commander registrations', () => {
  const rows = desktopArgs();
  expect(rows).toContainEqual(['secret', 'backup', 'session', 'save', '--json']);
  for (const row of rows) {
    const args = row[0] === '--config-dir' ? row.slice(2) : row;
    const root = program.commands.find(c => c.name() === args[0]);
    if (!root) throw new Error('Unknown desktop CLI root ' + args[0]);
    const parser = new Command().exitOverride().enablePositionalOptions().addCommand(syntax(root));
    for (const o of program.options) parser.addOption(new Option(o.flags));
    try { parser.parse(row, { from: 'user' }); }
    catch (e) { throw new Error(row.join(' ') + ' — ' + String(e)); }
  }
});
