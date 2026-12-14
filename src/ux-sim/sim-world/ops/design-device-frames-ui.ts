import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { createDesignBoard, type DesignBoard, type DesignDevice } from '../../../design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../../../design/design-store.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const tokenHash = (tokens: DesignBoard['themeTokens']) => createHash('sha256').update(JSON.stringify(Object.entries(tokens).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-DEVICE-FRAMES-UI',
  title: 'Device frame switches preserve design tokens',
  async run(ctx) {
    const projectRoot = join(ctx.universeRoot, 'project');
    mkdirSync(projectRoot, { recursive: true });
    const store = createDesignStore({ projectRoot });
    const board = store.saveBoard(createDesignBoard({
      id: 'board', projectId: 'project', title: 'Board', activeDevice: 'desktop', updatedAt: '2026-01-01T00:00:00.000Z',
      themeTokens: { '--surface': '#ffffff', '--accent': '#2563eb' },
      frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'desktop', width: 1280, height: 800,
        layers: [{ id: 'root', name: 'Root', kind: 'container', dataEl: 'design.layer.2', tokenRefs: {}, children: [
          { id: 'button', name: 'Button', kind: 'button', dataEl: 'design.layer.3', tokenRefs: { fill: '--accent' } },
          { id: 'existing', name: 'Existing', kind: 'button', dataEl: 'design.layer.1', tokenRefs: {} },
        ] }] }],
    }));
    const dom = new JSDOM('<main></main>', { pretendToBeVisual: true });
    const win = dom.window;
    const globals = globalThis as Record<string, unknown>;
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = keys.map((key) => Object.getOwnPropertyDescriptor(globals, key));
    const values: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const key of keys) Object.defineProperty(globals, key, { configurable: true, writable: true, value: values[key] });
    const react = requirePwa('react') as { createElement(c: unknown, p: object): unknown; act(f: () => void | Promise<void>): Promise<void> };
    const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: Element): { render(node: unknown): void; unmount(): void } };
    const root = createRoot(win.document.querySelector('main')!);
    const errors: string[] = [];
    try {
      const editorPath = '../../../../apps/pwa/src/components/design/DesignCanvasEditor.tsx';
      const { DesignCanvasEditor } = await import(editorPath);
      const saves: string[] = [];
      await react.act(async () => root.render(react.createElement(DesignCanvasEditor, { board, frameId: 'frame', onSave: (value: DesignBoard) => { saves.push(value.activeDevice); try { return store.saveBoard(value); } catch (error) { errors.push(`save: ${String(error)}`); throw error; } } })));
      const expectedHash = '91d4b7f2ea5513121ddf3a9ab5b605c83e1abf21ec9973c25e4d961b7720995d';
      let previous = '1280px:800px';
      for (const [device, width, height] of [['mobile', '390px', '844px'], ['web', '1440px', '900px'], ['desktop', '1280px', '800px']] as const) {
        const button = win.document.querySelector(`[data-el="design.canvas.device.${device}"]`) as HTMLElement | null;
        if (!button) { errors.push(`C1 missing ${device} button`); break; }
        await react.act(async () => button.click());
        const frame = win.document.querySelector('[data-el="design.canvas.frame"]') as HTMLElement | null;
        const size = `${frame?.style.width}:${frame?.style.height}`;
        if (size !== `${width}:${height}` || size === previous || button.getAttribute('aria-pressed') !== 'true') errors.push(`C1 ${device} frame ${size}`);
        previous = size;
        const save = win.document.querySelector('[data-el="design.canvas.save"]') as HTMLElement;
        if ((save as HTMLButtonElement).disabled) errors.push(`save disabled for ${device}; status=${win.document.querySelector('[data-el="design.canvas.save-status"]')?.textContent}`);
        await react.act(async () => { save.click(); });
        await react.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        const stored = store.loadBoard('board')!;
        if (device === 'desktop') {
          const layer = stored.frames[0]?.layers[0];
          if (stored.frames[0]?.width !== 1280 || stored.frames[0]?.height !== 800 || layer?.dataEl !== 'design.layer.2' || layer.children?.[0]?.dataEl !== 'design.layer.3' || layer.children?.[1]?.dataEl !== 'design.layer.1' || layer.children?.[0]?.tokenRefs.fill !== '--accent') errors.push('desktop persistence or data-el preservation failed');
        }
        if (stored.activeDevice !== device || JSON.stringify(stored.themeTokens) !== JSON.stringify({ '--surface': '#ffffff', '--accent': '#2563eb' }) || tokenHash(stored.themeTokens) !== expectedHash) errors.push(`U1 ${device} state=${stored.activeDevice} saves=${saves.join(',')} status=${win.document.querySelector('[data-el="design.canvas.save-status"]')?.textContent} tokens=${JSON.stringify(stored.themeTokens)} hash=${tokenHash(stored.themeTokens)}`);
      }
      const before = readFileSync(store.boardPath('board'), 'utf8');
      let refused = false;
      try { handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation: { kind: 'switch-device', boardId: 'board', device: 'unknown' as DesignDevice } }); } catch { refused = true; }
      if (!refused || readFileSync(store.boardPath('board'), 'utf8') !== before) errors.push('E1 unknown device was not refused without changing the board');
      ctx.recorder.event('design.device-frames', { failures: errors, tokenHash: expectedHash });
      return errors.length ? { ok: false, reason: 'device frame contract failed', diff: errors.join(' | ') } : { ok: true };
    } finally {
      await react.act(async () => root.unmount());
      keys.forEach((key, i) => { const descriptor = saved[i]; if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key]; });
      win.close();
    }
  },
}];
