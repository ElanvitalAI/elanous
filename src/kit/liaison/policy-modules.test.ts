import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { LIAISON_MAP_PATH, parseLiaisonMap, resolveLiaisonPolicy } from './index.js';

const text = readFileSync(LIAISON_MAP_PATH, 'utf8');
const manifest = parse(text);
const read = (file: string) => parse(readFileSync(join(dirname(LIAISON_MAP_PATH), file), 'utf8'));

test('support KPIs and board are separate flat leaves, equivalent to inline policy in declaration order', () => {
  const { stage_imports, board_import, ...inline } = manifest;
  expect(stage_imports).toBeArray();
  expect(inline.situation_board).toBeUndefined();
  const leaves = [...stage_imports, board_import, ...manifest.event_imports];
  expect(new Set(leaves).size).toBe(leaves.length);
  for (const file of leaves) {
    expect(file).not.toBe(basename(LIAISON_MAP_PATH));
    const leaf = read(file);
    for (const key of ['stage_imports', 'board_import', 'event_imports']) expect(Object.hasOwn(leaf, key)).toBe(false);
  }
  inline.kpi_tree = { ...inline.kpi_tree, stages: [...inline.kpi_tree.stages, ...stage_imports.flatMap(read)] };
  inline.situation_board = read(board_import);
  const expected = parseLiaisonMap(stringify(inline));
  expect(expected.errors).toEqual([]);
  expect(parseLiaisonMap(text)).toEqual(expected);
  expect(resolveLiaisonPolicy(text).kpi_tree).toEqual(inline.kpi_tree);
});

test('invalid imports fail closed without reading a parent or accepting a second board', () => {
  for (const patch of [
    { stage_imports: [] }, { stage_imports: [manifest.stage_imports?.[0], manifest.stage_imports?.[0]] },
    { board_import: basename(LIAISON_MAP_PATH) }, { board_import: '../' + manifest.board_import },
    { situation_board: [] },
  ]) expect(parseLiaisonMap(stringify({ ...manifest, ...patch })).map).toBeNull();
});
