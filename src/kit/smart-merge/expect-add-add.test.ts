import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runLadderSync } from './conflict-ladder.js';
import type { GitRun } from '../../git-fs/smart-run.js';
import { sceneMainTitleLines } from '../../land-graph/smart-merge/body.js';

const path = 'src/ux-sim/worlds/expect/els/core-findings-els-rest-u1.json';
const branch = `{
  "schema": 1,
  "entries": {
    "els/CORE-FINDINGS-ELS-REST-U1": {
      "expect": "green",
      "greenSince": "2026-12-26 CORE-FINDINGS-ELS-REST-U1",
      "reason": "The ELS socket listing bounds Git probes and shows the final change while the existing storm scene stays green."
    }
  }
}\n`;
const main = `{
  "schema": 1,
  "entries": {
    "els/CORE-FINDINGS-ELS-REST-U1": {
      "expect": "green",
      "reason": "The shipped listing bounds probes and reports the final change.",
      "greenSince": "2026-12-26 CORE-FINDINGS-ELS-REST-U1"
    }
  }
}\n`;

function ladder(file: string, ours: string, theirs: string) {
  const root = mkdtempSync(join(tmpdir(), 'expect-add-add-'));
  try {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), 'conflict');
    const git: GitRun = args => {
      let status = 0, stdout = '';
      if (args[0] === 'diff') stdout = `${file}\0`;
      else if (args[0] === 'show') {
        if (args[1] === `:1:${file}`) status = 128;
        else stdout = args[1] === `:2:${file}` ? ours : theirs;
      }
      return { status, stdout, stderr: '' };
    };
    const result = runLadderSync(git, root);
    return { result, text: readFileSync(join(root, file), 'utf8') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('add/add expect merges the real 57858 record with main fields', () => {
  const { result, text } = ladder(path, branch, main);
  expect(result.remaining).toHaveLength(0);
  expect(result.resolved[0]?.rule).toBe('registry-structural');
  expect(JSON.parse(text)).toEqual(JSON.parse(main));
});

test('add/add expect reports a differing expect and does not resolve it', () => {
  const { result } = ladder(path, branch.replace('"green"', '"red"'), main);
  expect(result.resolved).toHaveLength(0);
  expect(result.remaining[0]?.clash?.keys).toContain('.entries.els/CORE-FINDINGS-ELS-REST-U1.expect');
});

test('missing base does not synthesize a registry policy base', () => {
  const { result } = ladder('graphs/policies/ops-values.yaml', branch, main);
  expect(result.resolved).toHaveLength(0);
  expect(result.remaining).toHaveLength(1);
});

test('a scene title only the branch rewrote is a loss, one both sides rewrote is main\'s', () => {
  const file = 'src/ux-sim/sim-world/els/a.ts', at = (title: string) => `export const s = {\n  id: 'A',\n  title: '${title}',\n};\n`;
  expect(sceneMainTitleLines(file, at('branch'), at('old'), at('old'), at('old'))).toEqual([]);
  expect(sceneMainTitleLines(file, at('branch'), at('main'), at('main'), at('old'))).toEqual(["title: 'branch',"]);
  expect(sceneMainTitleLines(file, at('branch'), at('main'), at('main'), null)).toEqual(["title: 'branch',"]);
});
