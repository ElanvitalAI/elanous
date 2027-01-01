// Resolve the PWA's React at runtime; root typechecking uses its declarations.
// @ts-expect-error PWA owns this dependency, outside the root module lookup.
import { createElement } from '../../../../apps/pwa/node_modules/react';
// @ts-expect-error PWA owns this dependency, outside the root module lookup.
import { createRoot } from '../../../../apps/pwa/node_modules/react-dom/client';
import { DesignCanvasEditor } from '../../../../apps/pwa/src/components/design/DesignCanvasEditor';
import type { DesignBoard } from '../../../design/design-model';

const board = (window as unknown as { fixture: DesignBoard }).fixture;
const client = { fetchResponse: (path: string, init?: RequestInit) => fetch(path, init) };
createRoot(document.querySelector('#root')!).render(createElement(DesignCanvasEditor, { board, frameId: 'frame', applyClient: client, onSave: async (next: DesignBoard) => {
  const response = await fetch('/save-board', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(next) });
  if (!response.ok) throw new Error('save failed');
  return response.json();
} }));
