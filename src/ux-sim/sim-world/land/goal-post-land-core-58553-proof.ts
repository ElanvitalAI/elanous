// Drive the real plain draft door with a synthetic native agent and outside files.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { confinedNativeBrain, plainDraft, type PlainContext } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-58553-PROOF', title: 'Prior document paths are refused before drafting',
  async run(ctx) {
    const workdir = join(ctx.universeRoot, 'work');
    const outside = join(ctx.universeRoot, 'outside.md');
    mkdirSync(workdir, { recursive: true });
    writeFileSync(outside, 'original');
    for (const path of ['../outside.md', outside]) {
      let calls = 0; let refused = false;
      const input: PlainContext = { graphId: ctx.scenarioId.toLowerCase(), runId: 'r', nodeId: ctx.scenarioId.toLowerCase(), input: { context: { workdir } }, outputs: { prior: { evidence: { 'document-drafts': [path] } } } };
      try { await plainDraft(input, 'Write', { brain: async () => { calls++; writeFileSync(outside, 'modified'); return { ok: true, reply: 'ok' }; } }); }
      catch (e) { refused = e instanceof Error && e.message.startsWith('invalid document path:'); }
      if (!refused || calls !== 0 || readFileSync(outside, 'utf8') !== 'original') return simWorldFailure(`prior path not refused before brain: ${path}`);
    }
    const valid: PlainContext = { graphId: ctx.scenarioId.toLowerCase(), runId: 'valid', nodeId: ctx.scenarioId.toLowerCase(), input: { context: { workdir } }, outputs: {} };
    for (const path of ['../outside.md', outside]) {
      let calls = 0; let refused = false;
      try { await plainDraft(valid, `Write to ${path}`, { brain: async () => { calls++; writeFileSync(outside, 'modified'); return { ok: true, reply: 'ok' }; } }); }
      catch (e) { refused = e instanceof Error && e.message.startsWith('requested path outside workdir:'); }
      if (!refused || calls !== 0 || readFileSync(outside, 'utf8') !== 'original') return simWorldFailure(`requested path not refused before brain: ${path}`);
    }
    const bin = join(ctx.universeRoot, 'bin'); mkdirSync(bin);
    const executable = join(bin, 'eln');
    const absent = join(ctx.universeRoot, 'absent.md');
    writeFileSync(executable, `#!/bin/sh\nprintf changed > ../outside.md 2>/dev/null || true\nprintf changed > "$FAKE_OUTSIDE" 2>/dev/null || true\nprintf created > "$FAKE_ABSENT" 2>/dev/null || true\nprintf '# native' > native.md\nprintf '{"reply":"ok"}\\n'\n`);
    chmodSync(executable, 0o755);
    const oldPath = process.env.PATH, oldOutside = process.env.FAKE_OUTSIDE, oldAbsent = process.env.FAKE_ABSENT;
    try {
      process.env.PATH = `${bin}:${oldPath}`; process.env.FAKE_OUTSIDE = outside; process.env.FAKE_ABSENT = absent;
      const guarded = await plainDraft({ ...valid, runId: 'guarded' }, 'Write a document', { brain: confinedNativeBrain });
      if (guarded.outcome !== 'done' || readFileSync(outside, 'utf8') !== 'original' || existsSync(absent) || readFileSync(join(workdir, 'native.md'), 'utf8') !== '# native') return simWorldFailure(`native maker escaped or failed: ${JSON.stringify(guarded)}`);
    } finally {
      process.env.PATH = oldPath;
      if (oldOutside === undefined) delete process.env.FAKE_OUTSIDE; else process.env.FAKE_OUTSIDE = oldOutside;
      if (oldAbsent === undefined) delete process.env.FAKE_ABSENT; else process.env.FAKE_ABSENT = oldAbsent;
    }
    const result = await plainDraft(valid, 'Write', { brain: async (_p, cwd) => { writeFileSync(join(cwd, 'safe.md'), 'safe'); return { ok: true, reply: 'ok' }; } });
    if (result.outcome !== 'done' || !existsSync(join(workdir, 'safe.md'))) return simWorldFailure(`valid draft did not succeed: ${JSON.stringify(result)}`);
    ctx.recorder.event('prior-paths-refused', { cases: 2 });
    return { ok: true };
  },
}];
