// The default CLI store excludes bot while an explicit bot scope remains available.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simCli } from '../../in-process-cli.js';
import { memoryCliTypeErrors } from './memory-cli-type-proof.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

function memoryStoreKinds(): string[] {
  const path = join(repo, 'src/seat-memory/memory-store.ts');
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === 'MemoryStore');
  if (!declaration || !ts.isTypeAliasDeclaration(declaration) || !ts.isUnionTypeNode(declaration.type)) throw new Error('MemoryStore union not readable');
  return declaration.type.types.map(member => {
    if (!ts.isTypeLiteralNode(member)) throw new Error('MemoryStore member is not a type literal');
    const kind = member.members.find(m => ts.isPropertySignature(m) && m.name.getText(source) === 'kind');
    if (!kind || !ts.isPropertySignature(kind) || !kind.type || !ts.isLiteralTypeNode(kind.type) || !ts.isStringLiteral(kind.type.literal)) throw new Error('MemoryStore kind is not a literal');
    return kind.type.literal.text;
  }).sort();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A233B255690E-PROOF',
  title: 'Memory CLI keeps bot scopes explicit and file stores type-safe',
  async run(ctx) {
    try {
      const kinds = memoryStoreKinds();
      if (kinds.join(',') !== 'bot,project,seat,user') throw new Error(`MemoryStore kinds: expected bot,project,seat,user; got ${kinds.join(',')}`);
      const sessionKinds = kinds.filter(kind => kind !== 'bot');
      if (sessionKinds.join(',') !== 'project,seat,user') throw new Error(`Session store kinds: expected project,seat,user; got ${sessionKinds.join(',')}`);
      const errors = memoryCliTypeErrors(repo);
      if (errors.length !== 0) throw new Error(`memory CLI store type error: ${errors.join('\n')}`);

      const root = join(ctx.universeRoot, `memory-cli-${ctx.seed}`);
      const cwd = join(root, 'cwd');
      mkdirSync(cwd, { recursive: true });
      const options = { mode: 'spawn' as const, stateRoot: join(root, 'state'), cwd, env: { HOME: root }, allowPaths: [['memory', 'add'], ['memory', 'list']] as const, timeoutMs: 60_000 };
      const add = await simCli(['memory', 'add', 'feedback', 'scope-proof', 'Remember this scope'], options);
      if (add.exitCode !== 0 || !add.stdout.includes('scope-proof')) throw new Error(`memory add failed: ${add.exitCode} ${add.stdout} ${add.stderr}`);
      const list = await simCli(['memory', 'list'], options);
      if (list.exitCode !== 0 || !list.stdout.includes('scope-proof')) throw new Error(`memory list failed: ${list.exitCode} ${list.stdout} ${list.stderr}`);

      const botRoot = join(ctx.universeRoot, `bot-memory-${ctx.seed}`);
      const botCwd = join(botRoot, 'cwd');
      mkdirSync(botCwd, { recursive: true });
      const bot = await simCli(['memory', 'add', 'feedback', 'bot-proof', 'Remember bot scope'], {
        ...options,
        stateRoot: join(botRoot, 'state'),
        cwd: botCwd,
        env: { HOME: botRoot, ELANOUS_MEMORY_STORE_SCOPE: 'bot' },
      });
      if (bot.exitCode === 0) throw new Error(`bot scope unexpectedly accepted by CLI: ${bot.stdout} ${bot.stderr}`);
      ctx.recorder.event('memory-cli-proof', { add: add.exitCode, list: list.exitCode, found: true, botRejected: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'memory-cli-store-contract', diff: String(error) };
    }
  },
}];
