// Plain data only: the same tree can cross the server or plugin boundary as JSON.
import { readDoc } from '../doc-files.js';
import { treeFromMarkdown } from './doc-tree-from-markdown.js';

export interface DocNode { type: string; children?: DocNode[]; [key: string]: unknown }
export interface DocNote { [key: string]: unknown }
export interface DocTree { title: string; head: Record<string, unknown>; children: DocNode[]; notes: readonly DocNote[] }
export interface TreeOptions { title?: string; notes?: readonly DocNote[]; thematicBreakIsPageBreak?: boolean }

/** Reads only through the project document door, which rejects links and paths outside the project. */
export async function treeOf(folder: string, path: string, options: TreeOptions = {}): Promise<DocTree> {
  const doc = await readDoc(folder, path);
  if (!doc.ok) throw new Error(`Cannot read document: ${doc.reason}`);
  if (doc.kind !== 'markdown' || doc.text === undefined) throw new Error('Not a markdown document');
  return treeFromMarkdown(doc.text, { title: path.split('/').pop()?.replace(/\.md(?:own)?$/iu, ''), ...options });
}
export { treeFromMarkdown } from './doc-tree-from-markdown.js';
export { whatIsLost } from './carries.js';

/** JSON command for server/plugin callers: read a project document and report losses, without writing it. */
if (import.meta.main) {
  const { whatIsLost } = await import('./carries.js');
  try {
    const request = JSON.parse(await Bun.stdin.text()) as { folder: string; path: string; options?: TreeOptions; form: import('./carries.js').CarryForm | string };
    const tree = await treeOf(request.folder, request.path, request.options);
    console.log(JSON.stringify({ tree, lost: whatIsLost(tree, request.form) }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1; // not-policy: conventional unsuccessful command exit
  }
}
