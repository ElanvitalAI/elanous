import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse, stringify } from 'yaml';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { readUnionTemplate } from '../../../kit/union-spec/compose.js';
import type { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-RESULT-PROVENANCE', title: 'Composition retains the template version',
  async run(ctx) {
    const root = ctx.universeRoot, goal = join(root, 'goal.txt');
    writeFileSync(goal, 'Make a small change.');
    const fleet = new Command(), printed: unknown[] = [];
    registerFleetUnion(fleet, { root: () => root, print: value => printed.push(value),
      execute: (() => { throw Error('execution not requested'); }) as typeof liveUnionImplementation,
      captain: async () => { const doc = parse(readUnionTemplate('code-pipeline')); doc.metadata.version = 99; return { text: stringify(doc) }; } });
    await fleet.parseAsync(['union', 'compose', '--name', 'mission-one', '--kind', 'code-pr', '--goal', goal, '--paths', 'src/example.ts', '--cell', 'CELL', '--vary'], { from: 'user' });
    const row = JSON.parse(readFileSync(join(root, 'union-compositions.jsonl'), 'utf8').trim());
    assert.equal(row.template, 'code-pipeline');
    assert.equal(row.templateVersion, 1);
    assert.equal(parse(row.yaml).metadata.version, 1);
    assert.equal(parse(row.yaml).metadata.name, 'mission-one');
    assert.equal(parse(row.yaml).metadata.cell, 'CELL');
    assert.equal(printed.length, 1);
    ctx.recorder.event('composition-provenance', { template: row.template, version: row.templateVersion });
    return { ok: true };
  },
}];
