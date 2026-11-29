import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { triggerRegistrationAnomalies } from './trigger-cli.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, triggerDeclSha } from './trigger-registry.js';

test('reports missing and malformed declarations without touching a registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-anomalies-'));
  const dir = join(root, 'graphs', 'triggers');
  mkdirSync(dir, { recursive: true });
  const decl = (id: string, owned = true) => `graph_id: ${id}\n${owned ? "supervisors:\n  - { ref: 'loop:keeper@1', role: primary }\n" : ''}loop:\n  owner: TC\n  trigger:\n    cron: '* * * * *'\n  goal:\n    kind: file-mtime\n    path: /tmp/done\n`;
  mkdirSync(join(root, 'graphs', 'loop-agents', 'keeper'), { recursive: true });
  writeFileSync(join(root, 'graphs', 'loop-agents', 'keeper', 'agent.yaml'), 'identity: { id: keeper }\n');
  writeFileSync(join(dir, 'existing.yaml'), decl('existing'));
  writeFileSync(join(dir, 'new.yaml'), decl('new'));
  // KPI-OWNERS: a detector nobody owns, and one naming an agent this tree does not have, are anomalies (the register door refuses them)
  writeFileSync(join(dir, 'orphan.yaml'), decl('orphan', false));
  writeFileSync(join(dir, 'ghost.yaml'), decl('ghost').replace('loop:keeper@1', 'loop:nobody@1'));
  writeFileSync(join(dir, 'bad.yaml'), 'graph_id: bad\n');
  writeFileSync(join(dir, 'recipes.yaml'), 'ignored');
  writeFileSync(join(dir, 'example.rhythm.yaml'), 'ignored');
  const declaration = readTriggerDecl('graphs/triggers/existing.yaml', root);
  const db = openTriggerRegistry(join(root, 'isolated-state'));
  expect(registerTrigger(db, declaration, { update: true }).created).toBe(true);
  expect(registerTrigger(db, declaration, { update: true })).toMatchObject({ created: false, updated: false });
  expect(listTriggers(db)).toHaveLength(1);
  db.close();
  const registered = [{ graphId: 'existing', declSha: triggerDeclSha(declaration) }];
  const result = triggerRegistrationAnomalies(root, registered);
  expect(result).toEqual([{ file: 'graphs/triggers/bad.yaml', error: expect.any(String) },
    { file: 'graphs/triggers/ghost.yaml', graphId: 'ghost', error: expect.stringContaining('owner supervisor nobody has no') },
    { file: 'graphs/triggers/new.yaml', graphId: 'new' },
    { file: 'graphs/triggers/orphan.yaml', graphId: 'orphan', error: expect.stringContaining('no owner supervisor') }]);
  expect(declaration.supervisor).toBe('keeper');
  expect(readTriggerDecl('graphs/triggers/orphan.yaml', root).supervisor).toBeUndefined();
  writeFileSync(join(dir, 'existing.yaml'), decl('existing').replace("* * * * *", '*/5 * * * *'));
  expect(triggerRegistrationAnomalies(root, registered)).toContainEqual({ file: 'graphs/triggers/existing.yaml', graphId: 'existing', error: 'registered declaration differs from source' });
  expect(triggerRegistrationAnomalies(join(root, 'absent'), [])).toEqual([{ file: 'graphs/triggers', error: expect.any(String) }]);
});
