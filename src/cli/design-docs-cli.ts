/** `eln design docs …` — the documents of a project from a conversation, here or on another computer. */
import type { Command } from 'commander';
import { listDocs, readDoc } from '../design/docs/doc-files.js';
import { docAsText } from '../design/docs/doc-as-text.js';
import { listDocForms } from '../design/docs/doc-forms.js';
import { writePack } from '../design/docs/pack/pack-write.js';
import { basename, resolve } from 'node:path';
import { goalFromSet } from '../design/docs/doc-goal.js';

type Run = (words: (options: { [key: string]: unknown }, args: readonly string[]) => string[], here: (options: { [key: string]: unknown }, args: readonly string[]) => Promise<string | void>) => (...given: unknown[]) => Promise<void>;
export interface DesignDocsCliDeps {
  readonly on: (command: Command) => Command;
  readonly run: Run;
  readonly ask: (method: string, path: string, body?: unknown) => Promise<Record<string, unknown>>;
  readonly out: (line: string) => void;
}
const WHY: Readonly<Record<string, string>> = { missing: 'it names something that is not in the drawing', locked: 'it is locked', 'not-understood': 'it could not be understood' };

export function registerDesignDocsCommands(design: Command, { on, run, ask, out }: DesignDocsCliDeps): void {
  const docs = design.command('docs').description('The documents of the project');
  const projectOption = (command: Command): Command => on(command).option('--project <folder>', 'the project folder on that computer');
  const folder = async (options: { [key: string]: unknown }): Promise<string> => {
    if (typeof options.project === 'string') return options.project;
    const boards = await ask('GET', '/v1/design/boards');
    if (typeof boards.repoRoot !== 'string') throw new Error('There is no open project; use --project <folder>');
    return boards.repoRoot;
  };
  const projectWords = (options: { [key: string]: unknown }): string[] => typeof options.project === 'string' ? ['--project', options.project] : [];
  projectOption(docs.command('pack').description('Export project documents to a file').option('--out <file>', 'the output file')).action(run(
    (o) => ['docs', 'pack', ...projectWords(o), ...(typeof o.out === 'string' ? ['--out', o.out] : [])],
    async (o) => {
      const root = await folder(o);
      const output = typeof o.out === 'string' ? o.out : `${basename(resolve(root))}.elanous`;
      out(await writePack(root, { out: output }));
    },
  ));
  projectOption(docs.command('ls').description('List project documents')).action(run((o) => ['docs', 'ls', ...projectWords(o)], async (o) => {
    const result = await listDocs(await folder(o));
    for (const file of result.files) out([file.path, file.kind, String(file.bytes), file.changedAt, file.editable ? 'editable' : 'read-only'].join('\t'));
    if (result.more) out('More documents were not shown');
  }));
  projectOption(docs.command('goal <ids...>').description('Build a goal from selected requirement IDs')).action(run((o, ids) => ['docs', 'goal', ...ids, ...projectWords(o)], async (o, ids) => {
    out(await goalFromSet(await folder(o), ids));
  }));
  projectOption(docs.command('forms').description('List available document forms')).action(run((o) => ['docs', 'forms', ...projectWords(o)], async (o) => {
    const result = await listDocForms(await folder(o));
    for (const form of result.forms) out([form.name, form.language, form.source, form.path].join('\t'));
    for (const ignored of result.ignored) out(ignored);
  }));
  projectOption(docs.command('see <file>').description('Read a document as text')).action(run((o, [file]) => ['docs', 'see', file!, ...projectWords(o)], async (o, [file]) => {
    const result = await readDoc(await folder(o), file!);
    if (!result.ok) throw new Error(result.reason === 'outside' ? 'That path is outside the project or cannot be followed safely' : `Cannot read document: ${result.reason}`);
    out(await docAsText(result.kind, result.bytes, result.text));
  }));
  projectOption(docs.command('open <file>').description('Show a document in the app')).action(run((o, [file]) => ['docs', 'open', file!, ...projectWords(o)], async (o, [file]) => {
    const result = await readDoc(await folder(o), file!);
    if (!result.ok) throw new Error(result.reason === 'outside' ? 'That path is outside the project or cannot be followed safely' : `Cannot open document: ${result.reason}`);
    throw new Error('Opening a document in the app from the command line is not available yet');
  }));
  on(docs.command('ask <file> <words>').description('Say it in words; the assistant draws into an .excalidraw file of the project'))
    .action(run((_o, [file, words]) => ['docs', 'ask', file!, words!], async (_o, [file, words]) => {
      const answer = await ask('POST', `/v1/design/docs?path=${encodeURIComponent(file!)}`, { action: 'ask', text: words });
      const made = (answer.made as [string, string][]).filter(([name]) => name).map(([, id]) => id), refused = answer.refused as { step: number; op: string; why: string; id?: string }[];
      out([String(answer.say), ...(made.length ? [`made: ${made.join(' ')}`] : []), ...refused.map((one) => `step ${one.step} (${one.op}${one.id ? ` ${one.id}` : ''}) was not done: ${WHY[one.why] ?? one.why}`)].join('\n'));
    }));
}
