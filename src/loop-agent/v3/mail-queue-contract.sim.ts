import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path/posix';
import ts from 'typescript';
import type { MailQueueEnv } from './mail-queue-contract.js';
import type { BodyEnv } from '../registry.js';
import { buildClosureGraph, gitClosureTree } from '../../../scripts/release-loop/gate-closure.js';
import { analyzeImportGraphScc } from '../../../scripts/release-loop/import-graph-scc.js';

// Baseline reproduction: bun test ./src/loop-agent/v3/mail-queue-contract.sim.ts
// The eager-runtime graph excludes type-only edges; it is not a TypeScript SCC measurement.
// Before: 43dad7a14032d6e41adf1e602af9d2972bcb66bf; after: 965454fadc2e8f37e704bfe1739f7109a8a22aed.
// Both: 34 reachable, 0 cycles, largest SCC 0, measured, 0 opaque.
// The removed type path was mail-queue-kind.ts -> registry.ts -> card.ts (BodyEnv -> AgentCard).
// Mutation: adding `import type { BodyEnv } from '../registry.js';` to the leaf produced:
// (fail) MAIL-QUEUE-LEAF-CONTRACT > exposes only the environment fields read by the queue and has no imports
// Restoring the leaf makes that check pass. The eager graph does not establish the type-graph SCC.
// The separate relative literal graph below includes type imports and literal import()/require(),
// but excludes aliases, packages, unresolved and computed loads: its SCC is a lower bound.
// Its baseline root -> registry -> root cycle uses the BodyEnv type edge and registry's literal loader.
// Before: 3827 reachable, root SCC 1407; after: 3828 reachable, root SCC 1407.

type Assert<T extends true> = T;
type Exact<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false;
type KeysCheck = Assert<Exact<keyof MailQueueEnv, 'stateRoot' | 'card'>>;
type CardKeysCheck = Assert<Exact<keyof MailQueueEnv['card'], 'id' | 'address'>>;
type CompatibilityCheck = Assert<BodyEnv extends MailQueueEnv ? true : false>;
const typeChecks: [KeysCheck, CardKeysCheck, CompatibilityCheck] = [true, true, true];

const minimal: MailQueueEnv = { stateRoot: '/state', card: { id: 'steward-mail', address: 'COS' } };

describe('MAIL-QUEUE-LEAF-CONTRACT', () => {
  test('records the committed eager graph before and after extraction', () => {
    const root = 'src/loop-agent/v3/mail-queue-kind.ts';
    const direct = [
      'src/loop-agent/memory.ts', 'src/loop-agent/policy-context.ts',
      'src/kit/incident/read-failure.ts', 'src/kit/decision-routing/mail-delegate.ts',
      'src/kit/loop-threads/index.ts',
    ];
    for (const commit of ['43dad7a14032d6e41adf1e602af9d2972bcb66bf', '965454fadc2e8f37e704bfe1739f7109a8a22aed']) {
      const tree = gitClosureTree(process.cwd(), commit);
      const graph = buildClosureGraph({ ...tree, roots: [root] }, { staticImportsOnly: true });
      const report = analyzeImportGraphScc({ ...tree, roots: [root], preload: [] }, [root], { complete: true, issues: [] }, { staticImportsOnly: true }, [], graph);
      expect(graph.staticImports.get(root)).toEqual(direct);
      expect([report.reachableFiles, report.cycleCount, report.largestScc, report.measured, report.opaqueFiles.length]).toEqual([34, 0, 0, true, 0]);
    }
  }, 30000);
  test('records the relative literal type-and-load graph before and after extraction', () => {
    const root = 'src/loop-agent/v3/mail-queue-kind.ts';
    const cases = [
      ['43dad7a14032d6e41adf1e602af9d2972bcb66bf', 3827, 'src/loop-agent/registry.ts'],
      ['965454fadc2e8f37e704bfe1739f7109a8a22aed', 3828, 'src/loop-agent/v3/mail-queue-contract.ts'],
    ] as const;
    for (const [commit, reachable, firstDirect] of cases) {
      const tree = gitClosureTree(process.cwd(), commit);
      const files = new Set(tree.files);
      const edges = new Map<string, string[]>();
      const queue = [root];
      const seen = new Set(queue);
      for (let i = 0; i < queue.length; i++) {
        const file = queue[i]!;
        if (!/\.[cm]?[jt]sx?$/.test(file)) { edges.set(file, []); continue; }
        const text = tree.read(file);
        if (text === undefined) throw new Error(`unreadable ${file}`);
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
        const deps = new Set<string>();
        const visit = (node: ts.Node): void => {
          let spec: string | undefined;
          if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) spec = node.moduleSpecifier.text;
          else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) spec = node.argument.literal.text;
          else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require') && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) spec = node.arguments[0].text;
          if (spec?.startsWith('.')) {
            const base = normalize(join(dirname(file), spec));
            const stem = base.replace(/\.[cm]?js$/, '');
            const candidates = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`, `${base}/index.ts`, `${base}/index.tsx`];
            const found = candidates.find(candidate => files.has(candidate));
            if (found) deps.add(found);
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
        edges.set(file, [...deps]);
        for (const dep of deps) if (!seen.has(dep)) { seen.add(dep); queue.push(dep); }
      }
      const reverse = new Map<string, string[]>();
      for (const [from, deps] of edges) for (const to of deps) reverse.set(to, [...(reverse.get(to) ?? []), from]);
      const back = new Set([root]);
      const pending = [root];
      for (let i = 0; i < pending.length; i++) for (const parent of reverse.get(pending[i]!) ?? []) if (!back.has(parent)) { back.add(parent); pending.push(parent); }
      expect(edges.size).toBe(reachable);
      expect(edges.get(root)?.[0]).toBe(firstDirect);
      expect(back.size).toBe(1407);
      expect(back.has('src/loop-agent/registry.ts')).toBe(true);
    }
  }, 60000);
  test('exposes only the environment fields read by the queue and has no imports', () => {
    expect(minimal.card.address).toBe('COS');
    expect(typeChecks).toEqual([true, true, true]);
    const path = new URL('./mail-queue-contract.ts', import.meta.url);
    const source = ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const dependencies: string[] = [];
    const fields: Record<string, string[]> = {};
    const visit = (node: ts.Node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) && node.moduleSpecifier || ts.isImportTypeNode(node) || ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) dependencies.push(node.getText(source));
      if (ts.isInterfaceDeclaration(node)) fields[node.name.text] = node.members.map(member => member.name?.getText(source) ?? '');
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(fields).toEqual({ MailQueueEnv: ['stateRoot', 'card'] });
    const card = (source.statements.find(ts.isInterfaceDeclaration)!.members[1] as ts.PropertySignature).type as ts.TypeLiteralNode;
    expect(card.members.map(member => member.name?.getText(source))).toEqual(['id', 'address']);
    expect(dependencies).toEqual([]);
  });
});
