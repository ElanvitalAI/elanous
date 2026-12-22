import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const documentPath = resolve(root, 'docs/conductor/SKYDIVE-RESPONSE.md');
const anchor = 'rtcu-skydive-umbrella-0424';
const id = 'GOAL-RTCU-SKYDIVE-UMBRELLA-0424-PROOF';

// The shipped document is the entry point for this documentation-only cell.
export function inspectMap(document: string, conductor: string): string[] {
  const errors: string[] = [];
  const start = document.indexOf(`<a id="${anchor}"></a>`);
  const end = document.indexOf('## 0. 한 장 요약 (SCQA)', start);
  if (start < 0 || end < start) return ['missing map'];
  const section = document.slice(start, end);
  if (!conductor.includes(`](SKYDIVE-RESPONSE.md#${anchor})`)) errors.push('missing umbrella entry');
  if (!section.includes('칸: RTCU-SKYDIVE-UMBRELLA-0424')) errors.push('missing cell');
  if (!section.includes('eln release checklist status --version 0.4.24')) errors.push('missing status source');
  const cells = [...section.matchAll(/\[([^\]]+)\]\(([^)]+\.yaml)\)/g)];
  if (!cells.some(([, label]) => label === 'RTCU-ELAN-SUPERVISOR')) errors.push('missing supervisor cell');
  for (const [, , target] of section.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
    const [path, fragment] = target!.split('#');
    const destination = path ? resolve(dirname(documentPath), path) : documentPath;
    if (!existsSync(destination)) { errors.push(`missing target: ${target}`); continue; }
    if (fragment) {
      const text = path ? readFileSync(destination, 'utf8') : document;
      const headings = [...text.matchAll(/^#+\s+(.+)$/gm)].map(([, h]) =>
        h!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-'));
      if (!text.includes(`id="${fragment}"`) && !headings.includes(fragment)) errors.push(`missing anchor: ${target}`);
    }
  }
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Skydive umbrella navigation resolves; removed map and broken cell links fail',
  async run(ctx) {
    const document = readFileSync(documentPath, 'utf8');
    const conductor = readFileSync(resolve(root, 'docs/conductor/CONDUCTOR.md'), 'utf8');
    const errors = inspectMap(document, conductor);
    const mutations = [
      inspectMap(document.replace(`<a id="${anchor}"></a>`, ''), conductor),
      inspectMap(document.replace('packs/graph/RTCU-CAPABILITY-ADAPTER.yaml', 'packs/graph/missing-cell.yaml'), conductor),
      inspectMap(document, conductor.replace(`](SKYDIVE-RESPONSE.md#${anchor})`, '](SKYDIVE-RESPONSE.md)')),
    ];
    ctx.recorder.event('documentation-navigation', { errors, mutations });
    if (errors.length || mutations.some(result => result.length === 0)) {
      return { ok: false, reason: 'umbrella navigation contract failed', diff: JSON.stringify({ errors, mutations }) };
    }
    return { ok: true };
  },
}];
