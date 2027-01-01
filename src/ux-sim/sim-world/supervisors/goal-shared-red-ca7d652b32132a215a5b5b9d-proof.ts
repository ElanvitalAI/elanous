import { simWorldScenarios as landScenarios } from '../land/goal-post-land-core-61902-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-CA7D652B32132A215A5B5B9D-PROOF',
  title: 'Strict GitRun proof preserves the existing land scene',
  async run(ctx) {
    const scene = landScenarios.find(row => row.id === 'GOAL-POST-LAND-CORE-61902-PROOF');
    if (!scene) return simWorldFailure('Strict GitRun proof is missing');
    const events: Array<{ name: string; data: Readonly<Record<string, unknown>> | undefined }> = [];
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      events.push({ name, data });
      ctx.recorder.event(name, data);
    } };
    const result = await scene.run({ ...ctx, recorder });
    if (result.ok !== true) return simWorldFailure(`Strict GitRun proof failed: ${JSON.stringify(result)}`);
    const strict = events.find(event => event.name === 'strict-gitrun')?.data;
    if (!strict || !Array.isArray(strict.actual) || strict.actual.length !== 0 || strict.unsupported !== false
      || !Array.isArray(strict.synthetic) || !strict.synthetic.some(d => d.code === 2353 && typeof d.message === 'string' && d.message.includes('stderr'))) {
      return simWorldFailure(`Strict GitRun diagnostics differ: ${JSON.stringify(strict)}`);
    }
    const land = events.find(event => event.name === 'ordinary-main-land')?.data?.actual;
    const expected = { ok: true, lands: [{ pr: 42, sha: 'abc123', at: '2026-12-18T06:40:00Z', author: 'Alice', files: ['docs/example.md'], fileStats: [{ path: 'docs/example.md', added: 3, deleted: 2, renamed: false }] }] };
    if (JSON.stringify(land) !== JSON.stringify(expected)) return simWorldFailure(`Existing land outcome differs: ${JSON.stringify(land)}`);
    return { ok: true };
  },
}];
