// A real door process, started the way HQ starts it. The server it should measure on does not exist, so its answer is a failure; without a process there
// is no answer at all, every cell stays «not measured», and the command stops without a word. It starts through `node-script`, so it also opens from the
// compiled install, where a path inside the program points at no file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDoors } from '../../../kit/grid/green-collect.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-DOOR-OPENS', title: 'A door opens as its own process and always leaves an answer', async run(ctx) {
  try {
    const repo = join(ctx.universeRoot, 'repo'), dir = join(ctx.universeRoot, 'doors-book'); mkdirSync(repo); execFileSync('git', ['-C', repo, 'init', '-q']);
    const doors = liveDoors({ dir, repo, stampRoot: ctx.universeRoot, evidenceOf: () => undefined, hosts: () => [] }), answer = join(dir, 'doors/one.answer.json');
    doors.start('one', 'no-such-server.invalid', [{ cell: 'A', row: 'C1', text: 'It opens', scene: 'fleet/A', parts: [{ text: 'it opens', patch: '' }] }]);
    for (let i = 0; i < 400 && !existsSync(answer); i++) await Bun.sleep(100);
    assert.ok(existsSync(answer), 'the door left an answer'); const said = JSON.parse(readFileSync(answer, 'utf8')) as { failed?: string }; assert.ok(said.failed, `the door said ${JSON.stringify(said)}`); assert.equal(doors.answer('one'), 'gone', 'a failed door is asked again elsewhere');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the door did not open', diff: saw(error) }; }
} }];
