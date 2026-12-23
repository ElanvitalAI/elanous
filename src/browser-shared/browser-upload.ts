import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { BrowserActionError, type Cdp } from './browser-agent-actions.js';

export function uploadPath(path: string, roots: readonly string[], fs: { realpath(p: string): string; isFile(p: string): boolean }): { ok: true; path: string } | { ok: false; why: string } {
  if (typeof path !== 'string' || !path.trim()) return { ok: false, why: 'File path is empty.' };
  const hidden = (p: string) => p.split(/[\\/]+/).some(part => part.startsWith('.') && part !== '.' && part !== '..');
  try {
    const requested = resolve(path);
    const actual = fs.realpath(requested);
    let hiddenPath = false;
    const allowed = roots.some(root => {
      try {
        const absoluteRoot = resolve(root);
        const realRoot = fs.realpath(absoluteRoot);
        const rel = relative(realRoot, actual);
        const requestedRel = relative(absoluteRoot, requested);
        const inside = (part: string) => part !== '' && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
        if (!inside(rel) || !inside(requestedRel)) return false;
        if (hidden(rel) || hidden(requestedRel)) { hiddenPath = true; return false; }
        return true;
      } catch { return false; }
    });
    if (!allowed) return { ok: false, why: hiddenPath ? 'Hidden files and folders are not allowed.' : 'File is outside the allowed folders.' };
    if (!fs.isFile(actual)) return { ok: false, why: 'Path is not a file.' };
    return { ok: true, path: actual };
  } catch {
    return { ok: false, why: 'File could not be read.' };
  }
}

export async function uploadAction(cdp: Cdp, args: { selector: string; path: string }, roots: readonly string[],
  /** Asked last. A chosen file is already the page's: it can be sent before anyone presses Submit. */
  ask: (file: { path: string; bytes: number }) => Promise<void>): Promise<{ uploaded: string; bytes: number }> {
  if (typeof args.selector !== 'string' || !args.selector.trim()) throw new BrowserActionError('bad-request', 'Selector is empty.');
  const checked = uploadPath(args.path, roots, { realpath: realpathSync, isFile: p => statSync(p).isFile() });
  if (!checked.ok) throw new BrowserActionError('refused', checked.why);
  let bytes: number;
  try { bytes = statSync(checked.path).size; } catch { throw new BrowserActionError('refused', 'File could not be read.'); }
  const doc = await cdp('DOM.getDocument', {});
  const root = (doc.root as { nodeId?: number } | undefined)?.nodeId;
  if (!root) throw new BrowserActionError('eval-error', 'Page document is unavailable.');
  const found = await cdp('DOM.querySelector', { nodeId: root, selector: args.selector });
  const nodeId = found.nodeId as number | undefined;
  if (!nodeId) throw new BrowserActionError('not-found', 'File input was not found.');
  const described = await cdp('DOM.describeNode', { nodeId });
  const node = described.node as { nodeName?: string; attributes?: string[] } | undefined;
  const attrs = node?.attributes ?? [];
  let type = '';
  for (let i = 0; i + 1 < attrs.length; i += 2) if (attrs[i].toLowerCase() === 'type') type = attrs[i + 1].toLowerCase();
  if (node?.nodeName?.toLowerCase() !== 'input' || type !== 'file') throw new BrowserActionError('refused', 'Selector is not a file input.');
  await ask({ path: checked.path, bytes });
  await cdp('DOM.setFileInputFiles', { nodeId, files: [checked.path] });
  return { uploaded: checked.path, bytes };
}
