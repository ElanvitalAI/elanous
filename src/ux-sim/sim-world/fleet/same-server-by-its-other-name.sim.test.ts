import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './same-server-by-its-other-name.js';
import { simWorldScenarios as existing } from './unnamed-cause-needs-no-answer.js';

test.each([['SAME-SERVER-BY-ITS-OTHER-NAME', simWorldScenarios], ['UNNAMED-CAUSE-NEEDS-NO-ANSWER', existing]] as const)('fleet/%s', async (_id, scenes) => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'same-server-'));
  try { expect(await scenes[0]!.run({ universeRoot, recorder: { event() {}, step() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
