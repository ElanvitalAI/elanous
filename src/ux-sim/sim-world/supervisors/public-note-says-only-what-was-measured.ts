// 칸: PUBLIC-NOTE-SAYS-ONLY-WHAT-WAS-MEASURED · SCENE-AUTHOR-622C1D2C5003043B8E8A6D3E
// Missing-table regression at the real release graph notes-public step. The requested
// supervisor entry point does not yet exist; this scene does not pretend to test it.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PUBLIC-NOTE-SAYS-ONLY-WHAT-WAS-MEASURED',
  title: 'A missing Windows measurement table blocks the public note',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'public-note-missing-table');
    mkdirSync(root, { recursive: true });
    const notesFile = join(root, 'final.md');
    const publicFile = join(root, 'final.public.md');
    writeFileSync(notesFile, '# Next\n\n## Features\n\n- Landed feature.\n');
    const clock = { rehearsalAt: '2026-12-25T10:00:00Z', cutAt: '2026-12-25T11:00:00Z', publishAt: '2026-12-25T12:00:00Z' };
    const step = releaseSteps('0.4.31', clock, { notesFile, prepDir: join(root, 'prep') }).find(row => row.id === 'notes-public');
    if (!step?.cmd) return simWorldFailure('notes-public command missing', 'notes-public command missing');
    const result = spawnSync('sh', ['-c', step.cmd], { encoding: 'utf8' });
    if (result.error || result.status === null) return simWorldFailure(`command failed to run: ${result.error?.message ?? 'unknown'}`, 'command failed to run');
    const written = existsSync(publicFile);
    ctx.recorder.event('missing-windows-measurement-table', { status: result.status, written, note: written ? readFileSync(publicFile, 'utf8') : null });
    if (written) return simWorldFailure('missing Windows measurement table did not block the public note', 'missing Windows measurement table did not block the public note');
    if (result.status === 0) return simWorldFailure('missing table produced no note but reported success', 'missing table produced no note but reported success');
    return simWorldFailure('owner notification and remaining contract are not implemented in this scene', 'owner notification and remaining contract are not implemented in this scene');
  },
}];
