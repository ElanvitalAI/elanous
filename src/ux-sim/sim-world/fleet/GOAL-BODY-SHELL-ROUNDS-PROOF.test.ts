import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The scenes run the real tool loop. Some older tests replace `src/llm.ts` for the rest of their process, so each scene gets its own.
const RUN = `const { simWorldScenarios } = await import(process.argv[1]);
const scene = simWorldScenarios.find(s => s.id === process.argv[2]);
console.log('RESULT ' + JSON.stringify(await scene.run({ universeRoot: process.argv[3], recorder: { event() {} } })));
process.exit(0);`;

for (const [id, title] of [
  ['GOAL-BODY-SHELL-ROUNDS-PROOF', 'a child harness'], ['GOAL-BODY-SHELL-ROUNDS-PROOF-SUBAGENT', 'a subagent'], ['GOAL-BODY-SHELL-ROUNDS-PROOF-CHAT', 'a chat'],
] as const) test(`shell rounds: ${title}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'shell-rounds-'));
  try {
    const run = Bun.spawnSync([process.execPath, '-e', RUN, join(import.meta.dir, 'GOAL-BODY-SHELL-ROUNDS-PROOF.ts'), id, root], { stdout: 'pipe', stderr: 'pipe' });
    const said = run.stdout.toString().split('\n').find(line => line.startsWith('RESULT '));
    expect(said ?? run.stderr.toString().slice(-600)).toBe('RESULT {"ok":true}');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
