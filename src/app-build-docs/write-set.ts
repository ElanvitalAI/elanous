// Convert the validated architecture's own Markdown into Design documents. This is
// deliberately pure: choosing an authorized project folder and writing the set is
// a separate operation, and model output must never choose a filesystem path.
import { createDoc, readDoc, writeDoc } from '../design/docs/doc-files.js';
import { updateReview } from '../design/docs/doc-review.js';
import { runsDocument } from './runs-doc.js';

export interface DocumentPlan {
  readonly ask: string;
  readonly assumptions: readonly { readonly statement: string; readonly source?: string }[];
  readonly markdown: string;
}

export type PlannedDocuments = Readonly<Record<string, string>>;

/** Extract canonical level-two sections without treating headings inside fences as sections. */
function sections(markdown: string): Map<string, string> {
  const result = new Map<string, string>();
  let name: string | undefined;
  let lines: string[] = [];
  let fence: string | undefined;
  const flush = () => { if (name) result.set(name, lines.join('\n').trim()); };
  for (const line of markdown.split(/\r?\n/u)) {
    const edge = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (edge) {
      if (!fence) fence = edge;
      else if (edge[0] === fence[0] && edge.length >= fence.length) fence = undefined;
    } else if (!fence) {
      const heading = /^##\s+(context|dataModel|api|sequences|deployment|security|tradeOffs|operations)(?:\s|$)/u.exec(line);
      if (heading) { flush(); name = heading[1]; lines = []; continue; }
      if (/^##\s/u.test(line)) { flush(); name = undefined; lines = []; continue; }
    }
    if (name) lines.push(line);
  }
  flush();
  return result;
}

function mermaid(text: string, kind: RegExp): string | undefined {
  for (const match of text.matchAll(/^\s*```mermaid\s*\n([\s\S]*?)^\s*```\s*$/gmu)) {
    const body = match[1]!.trim();
    if (kind.test(body)) return body + '\n';
  }
  return undefined;
}

/** Use only supplied material: IDs and diagrams must come from the architecture. */
export function planDocuments(plan: DocumentPlan): PlannedDocuments {
  const part = sections(plan.markdown);
  const get = (key: string) => part.get(key) ?? '';
  const doc = (title: string, body: string) => `# ${title}\n\n${body.trim()}\n`;
  const assumptions = plan.assumptions.map((item, index) => `### REQ-${index + 1}\n${item.statement}`).join('\n\n');
  const data = get('dataModel');
  const noDatabase = /\b(?:no database|without (?:a )?database|does not (?:use|need|require) (?:a )?database)\b/iu.test(data);
  const sequence = mermaid(get('sequences'), /^sequenceDiagram\b/u);
  const er = mermaid(data, /^erDiagram\b/u);
  return {
    '00-overview.md': doc('Overview', `${plan.ask}\n\n${get('context')}`),
    '01-requirements.md': doc('Requirements and assumptions', `${assumptions}\n\n${get('tradeOffs')}`),
    '02-ux.md': doc('UX', get('context')),
    '03-frontend.md': doc('Frontend', get('context')),
    '04-backend.md': doc('Backend', `${get('api')}\n\n${get('sequences')}\n\n${get('security')}`),
    ...(sequence ? { 'sequence.mmd': sequence } : {}),
    '05-data.md': noDatabase ? 'This plan does not use a database.\n' : doc('Data', data),
    ...(er ? { 'data.mmd': er } : {}),
    '06-runs.md': runsDocument(plan),
    '06-cloud.md': doc('Cloud and runtime', get('deployment')),
    '07-deploy.md': doc('Deployment and operations', `${get('deployment')}\n\n${get('operations')}`),
  };
}

export interface WriteSetResult {
  readonly written: string[];
  readonly proposals: Array<{ path: string; proposal: string; reason: 'changed' }>;
}

/** Conservative fallback until the document-set write door is available. Existing
 * documents are never replaced: even an earlier generated file may have been
 * edited. Proposal names are exclusive so concurrent writes cannot lose text. */
export async function writeSet(folder: string, plan: DocumentPlan, author?: { provider: string; model: string }): Promise<WriteSetResult> {
  const record = async (path: string, version: string) => {
    if (!author?.provider.trim() || !author.model.trim()) return;
    await updateReview(folder, async (store) => {
      store.authors ??= {};
      store.authors[path] = { version, provider: author.provider, model: author.model };
    });
  };
  const written: string[] = [];
  const proposals: WriteSetResult['proposals'] = [];
  for (const [name, body] of Object.entries(planDocuments(plan))) {
    const path = `docs/${name}`;
    const created = await createDoc(folder, path, body);
    if (created.ok) { await record(path, created.version); written.push(path); continue; }
    if (created.reason !== 'exists') throw new Error(`Document ${path} refused: ${created.reason}`);
    const existing = await readDoc(folder, path);
    if (!existing.ok) throw new Error(`Document ${path} refused: ${existing.reason}`);
    if (existing.text === body) continue;
    if (name === '06-runs.md' && existing.text) {
      // Only replace a document that is exactly one of our generated texts, possibly
      // with its prior-step note. A person's edits remain a proposal instead.
      const oldStep = /^# Runs .+ \(step ([abc])\)\n/u.exec(existing.text)?.[1];
      const oldReason = /^# Runs .+ \(step [abc]\)\n\n([^\n]+)\n/u.exec(existing.text)?.[1];
      const newStep = /^# Runs .+ \(step ([abc])\)\n/u.exec(body)?.[1];
      const withoutBefore = existing.text.replace(/\nBefore: step [abc]\.\n$/u, '');
      const generated = oldStep && oldReason && runsDocument({ ...plan, assumptions: [{ statement: `assumed: Step ${oldStep}: ${oldReason}` }] });
      if (oldStep && newStep && oldStep !== newStep && generated === withoutBefore) {
        const updated = await writeDoc(folder, path, `${body}\nBefore: step ${oldStep}.\n`, existing.version);
        if (!updated.ok) throw new Error(`Document ${path} refused: ${updated.reason}`);
        await record(path, updated.version);
        written.push(path);
        continue;
      }
      // A repeat of the same transition must not create a proposal.
      if (newStep && oldStep === newStep && withoutBefore === body) continue;
    }
    const dot = name.lastIndexOf('.');
    const stem = name.slice(0, dot), extension = name.slice(dot);
    let proposal = '';
    for (let n = 1; n <= 1000; n++) {
      proposal = `docs/${stem}.proposal${n === 1 ? '' : `-${n}`}${extension}`;
      const result = await createDoc(folder, proposal, body);
      if (result.ok) { await record(proposal, result.version); break; }
      if (result.reason !== 'exists') throw new Error(`Proposal ${proposal} refused: ${result.reason}`);
      proposal = '';
    }
    if (!proposal) throw new Error(`Proposal limit reached for ${path}`);
    proposals.push({ path, proposal, reason: 'changed' });
  }
  return { written, proposals };
}
