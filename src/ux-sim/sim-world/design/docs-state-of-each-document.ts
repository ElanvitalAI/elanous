// A project list reads Markdown status through the real documents route without modifying files.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-STATE-OF-EACH-DOCUMENT',
  title: 'Markdown document states in the project list',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'requirements.md'), '# Requirements\n');
    writeFileSync(join(folder, 'draft.md'), '# Draft\n');
    const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
    const address = 'http://localhost/v1/design/docs?path=requirements.md';
    const read = await handleDesignDocs(new Request(address), where);
    const initial = await read.json() as { version: string };
    const saved = await handleDesignDocs(new Request(`${address}&action=state`, { method: 'POST', body: JSON.stringify({ status: 'approved', version: initial.version }) }), where);
    const stored = readFileSync(join(folder, 'requirements.md'), 'utf8');
    if (!saved.ok || stored !== '---\nstatus: approved\n---\n# Requirements\n') return simWorldFailure('approval storage', `expected approved front matter; got HTTP ${saved.status}: ${JSON.stringify(stored)}`);
    const response = await handleDesignDocs(new Request('http://localhost/v1/design/docs'), where);
    const result = await response.json() as { files: { path: string; status?: string }[] };
    const approved = result.files.find((f) => f.path === 'requirements.md')?.status;
    const draft = result.files.find((f) => f.path === 'draft.md')?.status;
    const unchanged = readFileSync(join(folder, 'draft.md'), 'utf8');
    ctx.recorder.event('document-states', { approved, draft, unchanged });
    if (approved !== 'approved' || draft !== 'draft' || unchanged !== '# Draft\n') {
      return simWorldFailure('Markdown list states', `expected approved, draft and unchanged draft; got ${approved}, ${draft}, ${JSON.stringify(unchanged)}`);
    }
    const current = await (await handleDesignDocs(new Request(address), where)).json() as { text: string; version: string };
    const edit = await handleDesignDocs(new Request(address, { method: 'PUT', body: JSON.stringify({ text: `${current.text}Changed\n`, version: current.version }) }), where);
    const edited = await edit.json() as { ok: boolean; movedToReview?: boolean; version: string };
    const after = readFileSync(join(folder, 'requirements.md'), 'utf8');
    if (!edited.ok || edited.movedToReview !== true || after !== '---\nstatus: review\n---\n# Requirements\nChanged\n') return simWorldFailure('approved edit', `expected review transition; got ${JSON.stringify(edited)} and ${JSON.stringify(after)}`);
    const next = await handleDesignDocs(new Request(address, { method: 'PUT', body: JSON.stringify({ text: `${after}Again\n`, version: edited.version }) }), where);
    const nextResult = await next.json() as { ok: boolean; movedToReview?: boolean };
    if (!nextResult.ok || nextResult.movedToReview !== undefined) return simWorldFailure('single transition', `expected no second transition; got ${JSON.stringify(nextResult)}`);
    return { ok: true };
  },
}];
