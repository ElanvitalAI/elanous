// Operations tools synchronize to the hand host before remote pregate starts.
// A hand host initially missing pregate.py and promise-check.py receives both tools with the expected contents.
// A tool synchronization or missing-tool failure identifies the guardian or RES-INFRA, not a generic RES contact.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export function identifiesToolOwner(diagnostic: string): boolean {
  return /guardian|RES-INFRA/i.test(diagnostic) && !/(?:RES\s*에\s*문의|contact\s+RES(?![\w-]))/i.test(diagnostic);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-TOOLS-REMOTE-SYNC',
  title: 'Operations tools sync before remote pregate and failures identify the real owner',
  async run(ctx) {
    const helper = fileURLToPath(new URL('./ops-tools-remote-sync-device.py', import.meta.url));
    const source = resolve(import.meta.dir, '../../../../seat-state/RES/tools/pregate.py');
    const result = spawnSync('python3', [helper, ctx.universeRoot, source], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`fake transport failed: ${result.stderr}`);
    const observed = JSON.parse(result.stdout) as { events: { kind: string; destination?: string }[]; diagnostic: string; handTools: string };
    for (const event of observed.events) ctx.recorder.event('transport', event);
    ctx.recorder.event('diagnostic', { text: observed.diagnostic });
    const tools = observed.handTools;
    const pregate = join(tools, 'pregate.py');
    const promise = join(tools, 'promise-check.py');
    const pregateIndex = observed.events.findIndex((event) => event.kind === 'copy' && event.destination?.endsWith('seat-state/RES/tools/pregate.py'));
    const promiseIndex = observed.events.findIndex((event) => event.kind === 'copy' && event.destination?.endsWith('seat-state/RES/tools/promise-check.py'));
    const startIndex = observed.events.findIndex((event) => event.kind === 'pregate-start');
    const ordered = pregateIndex >= 0 && promiseIndex >= 0 && startIndex > pregateIndex && startIndex > promiseIndex;
    const contents = existsSync(pregate) && existsSync(promise)
      && readFileSync(pregate, 'utf8') === 'fixture pregate tool\n'
      && readFileSync(promise, 'utf8') === 'fixture promise tool\n';
    const owner = identifiesToolOwner(observed.diagnostic);
    ctx.recorder.event('checks', { ordered, contents, owner });
    if (!ordered) return { ok: false, reason: 'operations tools are not synchronized before remote pregate', diff: 'operations tools are not synchronized before remote pregate' };
    if (!contents) return { ok: false, reason: 'the hand host lacks the expected operations tools', diff: 'the hand host lacks the expected operations tools' };
    if (!owner) return { ok: false, reason: 'missing-tool diagnostic does not identify the guardian or RES-INFRA', diff: 'missing-tool diagnostic does not identify the guardian or RES-INFRA' };
    return { ok: true };
  },
}];
