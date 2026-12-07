import { deepStrictEqual, ok } from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { mcpResultSheets, sheetFromText } from '../../../../apps/pwa/src/lib/rich-widgets.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { knowledgeDbPath } from '../../../domains/knowledge.js';
import { getProjectContextReceptor } from '../../../project/project-context.js';
import { getProjectKnowledge, projectKnowledgeDomain } from '../../../project/project-knowledge.js';
import { withProjectRelations } from '../../../project/project-relations-tool.js';
import { ProjectStore } from '../../../project/project-store.js';
import type { SimWorldScenario } from '../types.js';

export async function verifyProjectRelations(root: string, edgeCases: boolean) {
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  const previousState = process.env.ELANOUS_STATE_DIR;
  const projectFolder = join(root, 'fictional');
  const folder = join(projectFolder, 'context');
  mkdirSync(folder, { recursive: true });
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_STATE_DIR = root;
  const knowledge = getProjectKnowledge();
  try {
    const project = new ProjectStore().create({ name: '가상 R&D', primaryFolder: projectFolder });
    function writeSheet(file: string, rows: string[][]) {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['과제ID', '선행과제ID'], ...rows]), '과제');
      writeFileSync(join(folder, file), XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    }
    writeSheet('robotics.xlsx', [['RB-B', edgeCases ? 'AI-A, UNKNOWN' : '']]);
    writeSheet('ai.xlsx', [['AI-A', 'RB-B, RB-B']]);
    writeSheet('physical-ai.xlsx', [['PA-A', 'AI-A']]);
    writeFileSync(join(folder, 'milestones.md'), '# 가상\n- Milestone GOV-M depends on AI-A\n');
    await getProjectContextReceptor().prepare(project.id);
    using db = new Database(knowledgeDbPath(), { readonly: true });
    const domain = projectKnowledgeDomain(project.id);
    const edges = () => db.query('SELECT dependent, predecessor, sources, invalid_at FROM project_relation_edges WHERE domain = ? ORDER BY key').all(domain);
    const before = edges();
    deepStrictEqual(before.length, edgeCases ? 5 : 3);
    const aiEdge = before.find((row) => (row as { dependent: string }).dependent === 'AI-A') as { sources: string };
    deepStrictEqual(Object.values(JSON.parse(aiEdge.sources)).flat(), [{ file: 'context/ai.xlsx', sheet: '과제', row: 2 }]);
    await knowledge.sync(project.id, { force: true });
    deepStrictEqual(edges(), before);

    const tool = withProjectRelations({
      kind: 'readonly', specs: [],
      async dispatch() { throw new Error('Unexpected tool'); },
    }, project.id);
    ok(tool.specs.some((spec) => spec.name === 'project_relations'));
    const call = (from: string, direction: string) => tool.dispatch('project_relations',
      { from, direction, depth: 2 }, { cwd: projectFolder, signal: new AbortController().signal }) as Promise<{
      rows: { id: string; kind: string; path: string[]; provenance: Array<Array<{ file: string; row: number }>> }[];
      cycle: boolean;
      dangling: Array<{ id: string; sources: Array<{ file: string; row: number }> }>;
    }>;
    const result = await call('RB-B', 'downstream');
    deepStrictEqual(result.rows.map(({ path }) => path), [
      ['RB-B', 'AI-A'], ['RB-B', 'AI-A', 'GOV-M'], ['RB-B', 'AI-A', 'PA-A'],
    ]);
    deepStrictEqual(result.rows.map(({ provenance }) => provenance.map((step) =>
      step.map(({ file, row }) => [file, row]))), [
      [[['context/ai.xlsx', 2]]],
      [[['context/ai.xlsx', 2]], [['context/milestones.md', 2]]],
      [[['context/ai.xlsx', 2]], [['context/physical-ai.xlsx', 2]]],
    ]);
    deepStrictEqual(result.rows[1]?.kind, 'milestone');
    deepStrictEqual(result.cycle, edgeCases);
    const [sheet] = mcpResultSheets(result);
    ok(sheet);
    deepStrictEqual(sheetFromText(sheet.text, sheet.source)?.columns.map(({ name }) => name), ['Task', 'Relation path', 'Source']);

    if (edgeCases) {
      const upstream = await call('RB-B', 'upstream');
      deepStrictEqual(upstream.rows.map(({ id, kind }) => [id, kind]), [['AI-A', 'task'], ['UNKNOWN', 'unknown']]);
      deepStrictEqual(upstream.dangling.map(({ id, sources }) => [id, sources[0]?.file, sources[0]?.row]),
        [['UNKNOWN', 'context/robotics.xlsx', 2]]);
      rmSync(join(folder, 'ai.xlsx'));
      deepStrictEqual((await call('RB-B', 'downstream')).rows, []);
      const retired = edges().find((row) => (row as { dependent: string }).dependent === 'AI-A') as { invalid_at: string };
      ok(retired.invalid_at);
      deepStrictEqual(edges().length, before.length);
    }
  } finally {
    knowledge.close();
    if (previousConfig) setElanousConfigDir(previousConfig, previousSource);
    else resetElanousConfigDir();
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map((edgeCases) => ({
  id: edgeCases ? 'relate-impact-edge' : 'relate-impact',
  title: edgeCases ? 'Cycles, dangling IDs and retired sources' : 'Cross-division impact with source rows',
  async run(ctx) {
    await verifyProjectRelations(ctx.universeRoot, edgeCases);
    return { ok: true };
  },
}));
