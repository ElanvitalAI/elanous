import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { acquireLockAsync } from '../../../storage/file-lock.js';
import { registerPlaybookCommands } from '../../../cli/playbook-cli.js';
import { PlaybookRunner, type PlaybookDriver } from '../../../kit/test-playbooks/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-ALL-ON-BOTH-ONE-TABLE', title: 'All checked playbooks on both systems',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'recipes');
    const dir = join(root, 'graphs/test-playbooks'); mkdirSync(dir, { recursive: true });
    for (const [id, machines] of [['one', '[windows, mac]'], ['two', '[windows, mac]'], ['three', '[windows, mac]'], ['four', '[windows, mac]'], ['five', '[mac]']]) {
      writeFileSync(join(dir, `${id}.yaml`), `schema: recipe@1\nkind: test\nid: ${id}\ntitle: { en: Test, ko: 테스트 }\nwhy: Test\narea: chat\nmachines: ${machines}\nsteps:\n  - { id: check, do: look, expect: { contains: right }, within_s: 0 }\n`);
    }
    let acquisitions = 0; let active = 0; let maxActive = 0; let yesterday = false;
    const driver: PlaybookDriver = { name: 'fake', actions: ['look'], async look(_step, context) { return { text: context.machine.kind === 'windows' && acquisitions === 2 && !yesterday ? 'wrong' : 'right' }; } };
    const runner = new PlaybookRunner({ root, stateRoot: join(root, 'state'), commit: 'abcdef1', drivers: { windows: driver, mac: driver },
      acquireMachine({ kind }) { acquisitions++; if (acquisitions === 7 && !yesterday) return null; active++; maxActive = Math.max(maxActive, active); return { row: { id: `fake-${kind}`, kind, processor: 'arm64', entry: { ssh: 'fake' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'fake', lease: {} }; },
      releaseMachine() { active--; },
    });
    const output: string[] = []; const previous = console.log;
    async function runEntry() { const command = new Command(); registerPlaybookCommands(command, { root, runner }); try { console.log = (...args: unknown[]) => { output.push(args.map(String).join(' ')); }; await command.parseAsync(['playbook', 'run', '--all', '--both', '--json'], { from: 'user' }); } finally { console.log = previous; } }
    mkdirSync(join(root, 'state/test-playbooks'), { recursive: true });
    const held = await acquireLockAsync(join(root, 'state/test-playbooks/all-both.lock'), { breakDeadHolder: true });
    try { await assert.rejects(runEntry(), /acquireLockAsync: timed out/, 'expected a competing suite to be refused'); assert.equal(acquisitions, 0, 'expected no device work while another suite holds the lock'); } finally { held.release(); }
    yesterday = true; await runEntry(); const first = JSON.parse(output.shift()!) as { id: string };
    yesterday = false; acquisitions = 0; await runEntry();
    const table = JSON.parse(output[0]!) as { schema: string; id: string; comparison: { previousTable: string | null; new: string[]; gone: string[]; still: string[]; verdictChanged: Array<{ recipe: string; before: string; after: string }> }; rows: Array<{ recipe: string; windows: { state: string; reason?: string }; mac: { state: string; reason?: string }; verdict: string }> };
    assert.deepEqual(table.comparison, { previousTable: first.id, new: ['four'], gone: [], still: [], verdictChanged: [{ recipe: 'four', before: 'ok', after: 'wrong' }, { recipe: 'three', before: 'ok', after: 'not-measured' }] }, 'expected exactly the verdict changes and new measured difference');
    const rows = table.rows;
    assert.equal(table.schema, 'playbook-table@1', 'expected a saved table record');
    assert.match(table.id, /^table-[0-9a-f-]+$/, 'expected a reopenable table id');
    const reopened: string[] = [];
    const showCommand = new Command(); registerPlaybookCommands(showCommand, { root, runner });
    try { console.log = (...args: unknown[]) => { reopened.push(args.map(String).join(' ')); }; await showCommand.parseAsync(['playbook', 'show', table.id, '--json'], { from: 'user' }); } finally { console.log = previous; }
    assert.deepEqual(JSON.parse(reopened[0]!), table, 'expected the complete table to reopen unchanged');
    acquisitions = 0; await runEntry();
    const third = JSON.parse(output[1]!) as { id: string; comparison: { previousTable: string | null; new: string[]; gone: string[]; still: string[]; verdictChanged: unknown[] } };
    assert.deepEqual(third.comparison, { previousTable: table.id, new: [], gone: [], still: ['four'], verdictChanged: [] }, 'expected the unchanged wrong recipe to remain a difference');
    yesterday = true; acquisitions = 0; await runEntry();
    const fourth = JSON.parse(output[2]!) as { comparison: { previousTable: string | null; new: string[]; gone: string[]; still: string[]; verdictChanged: unknown[] } };
    assert.deepEqual(fourth.comparison, { previousTable: third.id, new: [], gone: ['four'], still: [], verdictChanged: [{ recipe: 'four', before: 'wrong', after: 'ok' }, { recipe: 'three', before: 'not-measured', after: 'ok' }] }, 'expected the fixed recipe to be gone');
    assert.deepEqual(rows.map(r => r.recipe), ['five', 'four', 'one', 'three', 'two'], 'expected every checked recipe in the table');
    assert.equal(rows[0]!.windows.state, 'not-applicable', 'expected the Mac-only recipe to leave Windows inapplicable');
    assert.equal(rows[1]!.windows.state, 'wrong', 'expected the wrong Windows result');
    assert.equal(rows[1]!.verdict, 'wrong', 'expected wrong result to fail the recipe');
    assert.equal(rows[3]!.mac.state, 'not-measured', 'expected missing machine to be not measured');
    assert.match(rows[3]!.mac.reason ?? '', /no free test machine/, 'expected a reason when the machine disappears');
    assert.equal(rows[4]!.verdict, 'ok', 'expected execution to continue after the missing machine');
    assert.equal(maxActive, 1, 'expected no overlapping runs');
    ctx.recorder.event('desktop.playbook-all', { rows, maxActive });
    return { ok: true };
  },
}];
