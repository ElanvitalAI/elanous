import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname } from 'node:path';
import pack from '../../../../graphs/policies/booth-studio-proposal.yaml';

export const proposalChannel = 'elanous:booth:proposal';
interface PrintWindow {
  loadFile(path: string): Promise<void>;
  destroy(): void;
  webContents: { printToPDF(options: { pageSize: 'A4'; landscape: boolean; printBackground: boolean; preferCSSPageSize: boolean }): Promise<Uint8Array> };
}
/** Print in a sandboxed, hidden window; exclusive creation preserves an earlier export. */
export async function printProposal(html: string, deps: { createWindow(): PrintWindow; savePath(): string; log?(line: string): void }): Promise<{ ok: true; path: string } | { ok: false }> {
  if (typeof html !== 'string' || Buffer.byteLength(html) > pack.max_html_bytes) { deps.log?.('[booth-studio] proposal failed'); return { ok: false }; }
  let win: PrintWindow | undefined;
  let path: string | undefined;
  let created = false;
  let temporary: string | undefined;
  try {
    temporary = await mkdtemp(join(tmpdir(), 'booth-proposal-'));
    const htmlPath = join(temporary, 'proposal.html');
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;
    const locked = /<head>/iu.test(html) ? html.replace(/<head>/iu, `<head>${csp}`) : `${csp}${html}`;
    await writeFile(htmlPath, locked, { mode: 0o600, flag: 'wx' });
    win = deps.createWindow();
    await win.loadFile(htmlPath);
    const bytes = await win.webContents.printToPDF({ pageSize: 'A4', landscape: true, printBackground: true, preferCSSPageSize: true });
    path = deps.savePath();
    await mkdir(dirname(path), { recursive: true });
    const file = await open(path, 'wx', 0o600); created = true;
    try { await file.writeFile(bytes); } finally { await file.close(); }
    deps.log?.('[booth-studio] proposal saved');
    return { ok: true, path };
  } catch {
    if (created && path) await rm(path, { force: true }).catch(() => undefined);
    deps.log?.('[booth-studio] proposal failed');
    return { ok: false };
  } finally { try { win?.destroy(); } catch { /* Already closed. */ } if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => undefined); }
}
