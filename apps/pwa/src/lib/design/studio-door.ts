import type { LiveBoard, StudioDoor } from '@/components/design/DesignStudio';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESIGN_DOCS_API, type DocsClient } from './design-docs-client';
import { pageProjectId } from './design-project';
import { DESIGN_BOARDS_API, exportDesignFrame, undoDesignBoard } from './design-boards-client';

/** The documents beside the board: of the project the board belongs to, also where the page's own address names another one (a room). */
export function studioDocs(client: Pick<DaemonClient, 'fetchResponse'>, project?: string): Pick<StudioDoor, 'docs' | 'project'> {
  const docs: DocsClient = { fetchResponse: (address, init) => {
    if (!project || !address.startsWith(DESIGN_DOCS_API)) return client.fetchResponse(address, init);
    const url = new URL(address, 'http://page'); url.searchParams.set('project', project);
    return client.fetchResponse(`${url.pathname}${url.search}`, init);
  } };
  return { docs, project: project ?? pageProjectId() ?? '' };
}

/** The board's door for the studio page (DESIGN-FREE-CANVAS): the same address the terminal command uses. */
export function studioDoor(client: Pick<DaemonClient, 'fetchResponse'>, id: string, project?: string): StudioDoor {
  const path = (query: Record<string, string> = {}): string => {
    const search = new URLSearchParams({ ...(project ? { project } : {}), ...query }).toString();
    return `${DESIGN_BOARDS_API}/${encodeURIComponent(id)}${search ? `?${search}` : ''}`;
  };
  const read = async (response: Response): Promise<Record<string, unknown>> => {
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok || body?.ok !== true) throw new Error(String(body?.why ?? body?.reason ?? `The board answered ${response.status}`));
    return body;
  };
  const post = async (body: unknown): Promise<Record<string, unknown>> => read(await client.fetchResponse(path(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  return {
    look: async (since) => { const body = await read(await client.fetchResponse(path(since ? { since } : {}))); return body.unchanged === true ? null : body.board as LiveBoard; },
    change: async (ops) => (await post({ action: 'canvas-ops', ops })).board as LiveBoard,
    ask: async (text, frame, layer, page) => { const body = await post({ action: 'canvas-ask', text, frame, layer, page }); return { say: String(body.say ?? ''), board: body.board as LiveBoard, made: (body.made ?? []) as string[] }; },
    undo: async () => await undoDesignBoard(client as never, id, undefined, project) as LiveBoard,
    redo: async () => (await post({ action: 'redo' })).board as LiveBoard,
    picture: async (frame) => { const made = await exportDesignFrame(client as never, id, frame); if (!made.ok) throw new Error(made.reason); return made.files; },
    uploadAsset: async (name, dataUrl) => {
      const body = await post({ action: 'upload-asset', name, dataUrl });
      return { asset: String(body.asset ?? ''), dataUrl: String(body.dataUrl ?? ''), width: Number(body.width ?? 0), height: Number(body.height ?? 0) };
    },
  };
}
