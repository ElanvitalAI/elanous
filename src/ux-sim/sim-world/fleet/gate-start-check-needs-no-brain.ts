// Done-when: The gate of a dispatched body whose brain cannot be read now still passes its start check, with no help text kept from before.
// Done-when: A start that fails once is asked once more; a CLI that fails twice fails the gate, and its line carries the sentence that was thrown.
// Done-when: The body itself is still refused without its brain.
//
// GATE-START-CHECK-NEEDS-NO-BRAIN (12-23): the real gate runs the real CLI of this repository; only the missing brain is staged. A kept help
// text is answered before the refused place, so the scene starts from a state folder that has none.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runIntegrityGate } from '../../../autopilot/build/integrity-gate.js';
import { debug } from '../../../debug/log.js';
import { helpCacheDir } from '../../../cli/help-cache.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { requireLiveCapsuleBrain } from '../../../worker/fleet-capsule-brain.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'GATE-START-CHECK-NEEDS-NO-BRAIN';
const REPO = resolve(import.meta.dir, '../../../..');
// a dispatched body on a relay brain whose address is gone
const BODY = { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_LLM_MODEL: 'hq:claude' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'The start check of a gate asks for no brain, is asked twice, and a start that fails says why',
  async run(ctx) {
    const kept = { ...process.env }, state = join(ctx.universeRoot, `state-${Math.random().toString(36).slice(2)}`);
    const cli = (name: string, text: string): string => {
      mkdirSync(join(ctx.universeRoot, name, 'bin'), { recursive: true });
      writeFileSync(join(ctx.universeRoot, name, 'bin', 'elanous.mjs'), text);
      return join(ctx.universeRoot, name);
    };
    try {
      mkdirSync(state, { recursive: true });
      Object.assign(process.env, BODY, { ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' }); delete process.env.ELANOUS_BRAIN_RELAY_URL;
      assert.throws(() => requireLiveCapsuleBrain(process.env), /relay URL missing for hq:claude/, 'a body without its brain was let in');
      const cache = helpCacheDir(effectiveInstanceRoot());
      assert.equal(cache.startsWith(state) && !existsSync(cache), true, `a help text was there before: ${cache}`);
      const starts = await runIntegrityGate(REPO, { steps: ['cli-smoke'] });
      const keptText = existsSync(cache), again = await runIntegrityGate(REPO, { steps: ['cli-smoke'] });
      const crash = await runIntegrityGate(cli('broken', "import { appendFileSync } from 'node:fs';\nappendFileSync('runs', 'x');\nconst add = () => { throw new Error('command agent is there twice'); };\nconst load = () => add();\nconst boot = () => load();\nconst main = () => boot();\nmain();\n"), { steps: ['cli-smoke'] });
      const once = await runIntegrityGate(cli('once', "import { existsSync, writeFileSync } from 'node:fs';\nif (!existsSync('seen')) { writeFileSync('seen', ''); throw new Error('the host could not read it'); }\nconsole.log('Usage');\n"), { steps: ['cli-smoke'] });
      // The sentence stands in the last lines, behind words that fill the summary; the log keeps the first word and the last one.
      const words: string[] = [], off = debug.registerSink({ emit: (rec: { category: string; data?: unknown }) => { if (rec.category === 'gate.step') words.push((rec.data as { output: string }).output); } } as never);
      const long = await runIntegrityGate(cli('long', "console.error(`FIRST ${'y'.repeat(30000)}\\n${'z'.repeat(300)}\\nerror: the port is taken\\nLAST`);\nprocess.exit(1);\n"), { steps: ['cli-smoke'] }).finally(off);
      ctx.recorder.event('gate', { starts: starts.log, crash: crash.log, once: once.log });
      assert.deepEqual([starts.passed, keptText, again.passed], [true, true, true], `the gate failed on a CLI that starts: ${starts.log}`);
      assert.doesNotMatch(starts.log, /RETRY/, 'the first start was refused');
      assert.deepEqual([crash.passed, readFileSync(join(ctx.universeRoot, 'broken', 'runs'), 'utf8').length % 2], [false, 0], 'a CLI that does not start passed, or was not asked twice');
      assert.match(crash.log, /error: command agent is there twice/, 'the gate does not say what was thrown');
      assert.match(long.log, /error: the port is taken/, `the sentence was pushed out by the words before it: ${long.log.slice(-600)}`);
      assert.deepEqual(words.map(text => [text.startsWith('FIRST'), text.trimEnd().endsWith('LAST'), text.length > 30_000]), [[true, true, true], [true, true, true]], 'the log lost a part of what the failed start said');
      assert.equal(once.passed, true, `a start that worked the second time failed the gate: ${once.log}`);
      return { ok: true };
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in kept)) delete process.env[k];
      Object.assign(process.env, kept);
    }
  },
}];
