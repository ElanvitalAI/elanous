import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = new URL('../../../../', import.meta.url).pathname;
// The comparison itself, from the file that runs before every landing.
const COMPARE = `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('pregate', sys.argv[1]); pregate = importlib.util.module_from_spec(spec); spec.loader.exec_module(pregate)
from pathlib import Path
head, main = (pregate.focused_failures(Path(d + '.raw'), 1, d) for d in sys.argv[2:4])
print(json.dumps(pregate.focused_delta(head, main)))`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-MOVED-LINE-IS-NO-NEW-FAILURE', title: 'A test that fails on main for the same reason is not new because of the time of day or a moved line',
  async run(ctx) {
    const dir = join(realpathSync(ctx.universeRoot), 'moved-line'); mkdirSync(dir, { recursive: true });
    const env = { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined };
    let n = 0;
    /** One test file with its service, run by the real bun in two checkouts, then compared. */
    const compare = (main: { service: string; test?: string }, head: { service: string; test?: string }) => {
      const at = [head, main].map((side, i) => {
        const tree = join(dir, `${++n}-${i ? 'main-tree' : 'source'}`); mkdirSync(tree);
        writeFileSync(join(tree, 'service.ts'), side.service);
        writeFileSync(join(tree, 'service.test.ts'), side.test ?? "import { test } from 'bun:test';\nimport { start } from './service';\ntest('the service starts', () => start());\n");
        const run = spawnSync(process.execPath, ['test', 'service.test.ts'], { cwd: tree, encoding: 'utf8', env });
        assert.equal(run.status, 1, `the test did not fail: ${run.stderr}`);
        writeFileSync(`${tree}.raw`, run.stdout + run.stderr);
        return tree;
      });
      const out = spawnSync('python3', ['-B', '-c', COMPARE, join(root, 'seat-state/RES/tools/pregate.py'), ...at], { encoding: 'utf8' });
      assert.equal(out.status, 0, out.stderr);
      const said = JSON.parse(out.stdout); ctx.recorder.event('compared', said); return said;
    };
    const service = (why: string) => `export function start(): void {\n  throw new Error('${why}');\n}\n`;
    const held = (at: string, why: string) => `import { expect, test } from 'bun:test';\ntest('the host is held', () => expect({ since: '${at}', why: '${why}' }).toEqual({ since: 'x', why: 'y' }));\n`;

    // PR 62871: the change added a line above, so the same refusal stands one line further down.
    assert.equal(compare({ service: service('app service refused') }, { service: `// one more line\n${service('app service refused')}` }).newRed, 0, 'a moved line was called a new failure');
    // PR 62731: the text of the failure carries the time of the run.
    const early = held('2026-12-30T23:20:10.128Z', 'no room'), late = held('2026-12-30T23:20:39.120Z', 'no room');
    assert.equal(compare({ service: '', test: early }, { service: '', test: late }).newRed, 0, 'the time of day was called a new failure');
    // Another error on the same test stays new, also when a line moved or a time differs beside it.
    const other = compare({ service: service('app service refused') }, { service: `// one more line\n${service('app key is readable')}` });
    assert.deepEqual([other.newRed, other.newFailures], [1, ['service.test.ts: (fail) the service starts']]);
    assert.equal(compare({ service: '', test: early }, { service: '', test: held('2026-12-30T23:20:39.120Z', 'wrong host') }).newRed, 1, 'another reason beside a time was forgiven');
    // A number that is neither a time nor a line still counts, and so does a port.
    assert.equal(compare({ service: service('3 files left') }, { service: service('4 files left') }).newRed, 1, 'another count was forgiven');
    assert.equal(compare({ service: service('no answer from service.example:8080') }, { service: service('no answer from service.example:9090') }).newRed, 1, 'another port was forgiven');
    return { ok: true as const };
  },
}];
