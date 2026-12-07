// CHAIN-CUT-MAIL-QUEUE-KIND-R2-1 — verify the leaf contract against its consumer.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { MailQueueEnv } from '../../../loop-agent/v3/mail-queue-contract.js';
import { liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { readBus } from '../../../op-context-bus/bus.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIL-QUEUE-LEAF-CONTRACT',
  title: 'Mail-queue options use an independent narrow contract',
  async run(ctx) {
    const contractPath = new URL('../../../loop-agent/v3/mail-queue-contract.ts', import.meta.url);
    const kindPath = new URL('../../../loop-agent/v3/mail-queue-kind.ts', import.meta.url);
    const contract = ts.createSourceFile(contractPath.pathname, readFileSync(contractPath, 'utf8'), ts.ScriptTarget.Latest, true);
    const kind = ts.createSourceFile(kindPath.pathname, readFileSync(kindPath, 'utf8'), ts.ScriptTarget.Latest, true);
    const dependencies: string[] = [];
    const fields: Record<string, string[]> = {};
    const accesses = new Set<string>();
    const signatures: Record<string, string> = {};
    const visitContract = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) && node.moduleSpecifier || ts.isImportTypeNode(node) || ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) dependencies.push(node.getText(contract));
      if (ts.isInterfaceDeclaration(node)) {
        fields[node.name.text] = node.members.map(member => member.name?.getText(contract) ?? '');
        for (const member of node.members) if (ts.isPropertySignature(member) && member.type && ts.isTypeLiteralNode(member.type)) fields[`${node.name.text}.${member.name.getText(contract)}`] = member.type.members.map(child => child.name?.getText(contract) ?? '');
      }
      ts.forEachChild(node, visitContract);
    };
    const visitKind = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'env') accesses.add(node.name.text);
      if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.getText(kind) === 'env.card') accesses.add(`card.${node.name.text}`);
      if (ts.isFunctionDeclaration(node) && node.name && ['createMailQueueBody', 'liveMailQueueDeps'].includes(node.name.text)) signatures[node.name.text] = node.parameters[0]?.type?.getText(kind) ?? '';
      ts.forEachChild(node, visitKind);
    };
    visitContract(contract);
    visitKind(kind);
    const actual = { dependencies, fields, accesses: [...accesses].sort(), signatures };
    const expected = { dependencies: [], fields: { MailQueueEnv: ['stateRoot', 'card'], 'MailQueueEnv.card': ['id', 'address'] }, accesses: ['card', 'card.address', 'card.id', 'stateRoot'], signatures: { createMailQueueBody: 'MailQueueEnv', liveMailQueueDeps: 'MailQueueEnv' } };
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    ctx.recorder.event('mail-queue-leaf-contract', { actual, expected });
    if (!ok) return { ok: false, diff: `expected ${JSON.stringify(expected)}; got ${JSON.stringify(actual)}`, reason: 'mail-queue leaf contract mismatch' };

    const env: MailQueueEnv = {
      stateRoot: join(ctx.universeRoot, 'mail-queue'),
      card: { id: 'steward-mail', address: 'SIM-QUEUE' },
    };
    const deps = liveMailQueueDeps(env);
    const pack = deps.pack();
    const space = pack.brief.space;
    const input = {
      body: 'Synthetic decision waiting for review',
      refs: ['sim:mail-queue'],
      key: 'sim:mail-queue',
      owner: pack.recipients[0]!,
    };
    ctx.recorder.event('mail-queue-pointer-requested', { space, input });
    const id = deps.pointer(input, space);
    const replayId = deps.pointer(input, space);
    const rows = readBus(env.stateRoot, space);
    const row = rows[0];
    const persisted = row && { id: row.id, from: row.from, body: row.body, owner: row.owner };
    ctx.recorder.event('mail-queue-pointer-observed', {
      returnedId: id !== null, replayMatched: replayId === id, rowCount: rows.length,
      from: persisted?.from, body: persisted?.body, owner: persisted?.owner,
    });
    if (id === null || replayId !== id || rows.length !== 1 || persisted?.id !== id ||
        persisted.from !== env.card.address || persisted.body !== input.body || persisted.owner !== input.owner) {
      return { ok: false, diff: 'Expected one persisted pointer from the synthetic card address after replay', reason: 'mail-queue pointer mismatch' };
    }
    return { ok: true };
  },
}];
