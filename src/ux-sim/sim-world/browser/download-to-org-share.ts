import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rig, Emitter } from '../desktop/fake-desktop-browser.js';
import { verifyDownloadReceipt, type DownloadReceipt } from '../../../../apps/desktop/src/browser-download-share.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

type Scene = 'happy' | 'smartscreen' | 'hash-mismatch';
async function runDownloadShareDevice(ctx: SimWorldScenarioContext, scene: Scene) {
  const shareRoot = join(ctx.universeRoot, 'scope-share');
  await mkdir(shareRoot, { recursive: true });
  const r = rig(join(ctx.universeRoot, 'desktop'));
  const received: DownloadReceipt[] = [];
  const inputs: string[] = [];
  // Device boundary: OFFICE-RELAY-CROSS-PC-HANDOFF resolves this authorized mount from world facts.
  r.pane.attachHost({ browserRect: () => null, browserChanged() {}, downloadShare: () => ({
    root: shareRoot, scope: { kind: 'org', id: 'fixture-org' }, nextUnit: 'fixture-next-unit',
    ...(scene === 'hash-mismatch' ? { transfer: async (_source: string, destination: string) => {
      await writeFile(destination, 'corrupted transport bytes', { flag: 'wx' });
    } } : {}),
    accept: async receipt => {
      if (!await verifyDownloadReceipt(shareRoot, receipt)) throw new Error('Receiver rejected integrity');
      received.push(receipt);
      inputs.push(await readFile(join(shareRoot, receipt.artifact), 'utf8'));
    },
  }) });
  try {
    await r.pane.agentAction('open', { url: 'https://example.test/download' });
    await r.pane.agentAction('handoff', {});
    const source = r.views.find(view => view.webContents.getURL() === 'https://example.test/download')!.webContents;
    let target = '';
    const item = Object.assign(new Emitter(), {
      getFilename: () => 'report.csv', setSavePath: (path: string) => { target = path; },
    });
    r.session.emit('will-download', { preventDefault() {} }, item, source);
    if (!target) return { ok: false, reason: 'Browser entry refused the synthetic download' };
    await writeFile(target, 'office download fixture\n');
    // SmartScreen denies completion at the OS boundary; Electron reports interrupted, not an OS-specific reason.
    for (const listener of item.listeners.get('done') ?? []) await listener({}, scene === 'smartscreen' ? 'interrupted' : 'completed');
    // Duplicate device delivery must not enqueue a second PC input.
    for (const listener of item.listeners.get('done') ?? []) await listener({}, 'completed');
    const other = await r.pane.agentAction('state', { spaceMember: 'fixture-other' });
    if (other.downloads !== undefined) return { ok: false, reason: 'Receipt leaked to another browser space' };
    const state = await r.pane.agentAction('state', {});
    const rows = state.downloads as Array<{ status: string; code?: string; receipt?: DownloadReceipt; card?: unknown }> | undefined;
    ctx.recorder.event('browser.download-share', { scene, rows, nextInputs: inputs.length });
    if (rows?.length !== 1) return { ok: false, reason: 'Expected one download hash/status row' };
    const row = rows[0]!;
    if (scene === 'smartscreen') return { ok: row.status === 'needs-human' && !!row.card && inputs.length === 0, reason: 'Blocked download requires human review and no relay input' };
    if (scene === 'hash-mismatch') return { ok: row.status === 'red' && row.code === 'hash-mismatch' && inputs.length === 0, reason: 'Corrupt share must produce a red hash row' };
    const receipt = received[0];
    if (!receipt) return { ok: false, reason: 'Next PC unit received no receipt' };
    const stored = JSON.parse(await readFile(join(shareRoot, receipt.artifact, '..', 'receipt.json'), 'utf8'));
    return { ok: row.status === 'green' && received.length === 1 && inputs[0] === 'office download fixture\n'
      && receipt.sha256 === '01c5fce4617fee956f3870e78441d48d0db7fbe45ab22d4575aa13e638407f8b' && JSON.stringify(stored) === JSON.stringify(receipt),
      reason: 'One download, persisted hash receipt and one verified next-unit input' };
  } finally { for (const view of r.views) view.webContents.close(); }
}
export async function runDownloadShare(ctx: SimWorldScenarioContext, scene: Scene): Promise<SimWorldScenarioOutcome> {
  const result = await runDownloadShareDevice(ctx, scene);
  return result.ok ? { ok: true } : simWorldFailure(`${scene}: ${result.reason}`);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-BROWSER-DOWNLOAD-TO-ORG-SHARE-PROOF', title: 'Browser completion publishes a scoped receipt and next-unit input', run: ctx => runDownloadShare(ctx, 'happy') },
  { id: 'BROWSER-DOWNLOAD-SMARTSCREEN', title: 'L2: OS-blocked download yields a human-review card', run: ctx => runDownloadShare(ctx, 'smartscreen') },
  { id: 'BROWSER-DOWNLOAD-HASH-MISMATCH', title: 'L2: corrupt transfer yields a red row and no next-unit input', run: ctx => runDownloadShare(ctx, 'hash-mismatch') },
];
