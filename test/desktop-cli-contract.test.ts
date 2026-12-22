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
        if (call === 'run' && bin?.includes('schtasks.exe')) return;
        const first = n.elements[0]!;
        const root = ts.isStringLiteral(first) ? first.text : '';
        if (root && (['cli', 'runCli', 'transferCli', 'backupCli', 'run'].includes(call ?? '')
          || (['execFile', 'spawn', 'spawnSync', 'execFileSync'].includes(call ?? '') && /^(bin|policy\.cli\.bin|['"](eln|elanous)['"])$/.test(bin ?? ''))
          || (ts.isVariableDeclaration(parent) && parent.name.getText(file).endsWith('_ARGS')))) {
          const args = n.elements.map(e => ts.isStringLiteral(e) ? e.text : 'value');
          const optional = n.elements.find(e => ts.isSpreadElement(e) && e.expression.getText(file).includes('?'));
          if (call === 'backupCli') backups.push(args);
          else if (call === 'cli' && n.elements.some(e => e.getText(file) === '...args')) wrapper = args;
          else if (optional) {
            const flags = optional.getText(file).match(/--[a-z-]+/g);
            if (!flags || n.elements.at(-1) !== optional) throw new Error('Unresolved argv in ' + path);
            const base = args.slice(0, -1);
            const variants = base[1] === 'value' ? ['--native', '--wsl'].map(m => [root, m, ...base.slice(2)]) : [base];
            for (const variant of variants) rows.push(variant, [...variant, ...flags]);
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
