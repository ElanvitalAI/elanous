// C2 evidence: the shipped document screen creates, searches, edits tables, and remembers export receivers through real product paths.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { exerciseProjectDocs } from '../../../../apps/pwa/sim/project-documents-can-be-made-and-found-rest-c2-harness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROJECT-DOCUMENTS-CAN-BE-MADE-AND-FOUND-REST-C2',
  title: 'Create, search, edit, and export project documents (C2)',
  async run(ctx) {
    const folder = await mkdtemp(join(ctx.universeRoot, 'project-documents-'));
    let actual: Awaited<ReturnType<typeof exerciseProjectDocs>>, original: string;
    try {
      actual = await exerciseProjectDocs(folder);
      original = await readFile(join(folder, 'docs', 'notes.puml'), 'utf8');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    ctx.recorder.event('project-documents.rest-c2', { ...actual, original });
    if (actual.created !== 'docs/scene-new.md') return simWorldFailure(`Created document was not opened (${actual.created ?? 'none'})`, 'created path differs');
    if (!actual.listed) return simWorldFailure('Created document is absent from the refreshed list', 'created document missing');
    if (actual.found !== 'docs/notes.puml') return simWorldFailure('Search result was not opened', 'search path differs');
    if (!actual.receiver?.split('|').includes('pdf')) return simWorldFailure(`Export receiver preference was not restored (${actual.receiver ?? 'none'})`, 'receiver preference differs');
    if (original !== 'A unique canary sentence.') return simWorldFailure('Existing document was changed', 'existing document differs');
    if (actual.table !== '| Name | 값  |\n| ---- | --- |\n| long | x   |') return simWorldFailure('Table was not aligned in the document editor', 'table content differs');
    return { ok: true };
  },
}];
