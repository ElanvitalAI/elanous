import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import { sideCommand, type ClientLayout } from './client-layout.js';
import { parseDeclarativeLayout } from './layout-api.js';
import type { ElsResult } from './core.js';

function isLayout(value: unknown): value is ClientLayout {
  if (!value || typeof value !== 'object') return false;
  const layout = value as Partial<ClientLayout>;
  return Number.isSafeInteger(layout.size?.cols) && Number.isSafeInteger(layout.size?.rows)
    && typeof layout.left?.shown === 'boolean' && Array.isArray(layout.left.groups)
    && typeof layout.right?.shown === 'boolean' && typeof layout.right.hiddenBySize === 'boolean'
    && Array.isArray(layout.overlays);
}

export function createClientLayouts() {
  const clients = new Map<Socket, { id: string; layout: ClientLayout | undefined }>();
  const pending = new Map<string, { viewer: Socket; finish: (result: ElsResult) => void }>();
  const unavailable = (): ElsResult => ({ exitCode: 1, message: 'Side panel update was not confirmed. Check els where.' });

  return {
    connect(viewer: Socket): (line: string) => void {
      const client = { id: randomUUID(), layout: undefined as ClientLayout | undefined };
      clients.set(viewer, client);
      viewer.once('close', () => {
        clients.delete(viewer);
        for (const call of pending.values()) if (call.viewer === viewer) call.finish(unavailable());
      });
      return (line) => {
        let value: { op?: string; id?: unknown; layout?: unknown; result?: Partial<ElsResult> };
        try { value = JSON.parse(line); } catch { return; }
        if (value?.op === 'client-layout' && isLayout(value.layout)) {
          const layout = value.layout;
          try {
            const splits = layout.splits ? parseDeclarativeLayout({ version: 1, root: layout.splits, overlays: [] }).root : null;
            client.layout = { ...layout, splits };
          } catch { /* Keep the latest valid layout if a client sends an invalid split tree. */ }
        }
        if (value?.op !== 'client-side-result' || typeof value.id !== 'string') return;
        const call = pending.get(value.id);
        const result = value.result;
        if (call?.viewer === viewer && result && (result.exitCode === 0 || result.exitCode === 1) && typeof result.message === 'string')
          call.finish({ exitCode: result.exitCode, message: result.message });
      };
    },
    where(): ElsResult {
      const rows = [...clients.values()].flatMap(({ id, layout }) => layout ? [{ ...layout, id }] : []);
      return { exitCode: 0, message: JSON.stringify(rows) };
    },
    side(raw: unknown, caller: Socket): Promise<ElsResult> | ElsResult {
      const command = sideCommand(raw);
      if (!command) return { exitCode: 2, message: 'Use side show, hide, view <shell|files|obsidian>, or width <cols|%>.' };
      const viewers = [...clients].filter(([viewer, client]) => !viewer.destroyed && client.layout !== undefined);
      if (viewers.length !== 1) return { exitCode: 1, message: viewers.length ? 'Multiple els screens are attached. Leave one open to change its side panel.' : 'No els screen is attached.' };
      const [viewer] = viewers[0]!;
      const id = randomUUID();
      return new Promise((resolve) => {
        const cancel = (): void => finish(unavailable());
        const finish = (result: ElsResult): void => {
          pending.delete(id);
          caller.off('close', cancel);
          resolve(result);
        };
        pending.set(id, { viewer, finish });
        caller.once('close', cancel);
        viewer.write(`${JSON.stringify({ type: 'client-side', id, command })}\n`, (error) => { if (error) finish(unavailable()); });
      });
    },
  };
}
