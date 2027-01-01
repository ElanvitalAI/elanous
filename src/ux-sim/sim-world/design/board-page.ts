// What a person gets on the screen when a document opens: the shipped list of viewers, drawn by the app's own React.
import { createRequire } from 'node:module';
import { viewerFor } from '../../../../apps/pwa/src/components/design/docs/viewers.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

// The look of the drawing package is a file for the browser; here it would only stop the page from being made.
Bun.plugin({ name: 'no-look-of-the-drawing', setup(build) { build.module('@excalidraw/excalidraw/index.css', () => ({ exports: {}, loader: 'object' })); } });

/** The page of one kind of document as it opens, before the file has come. */
export async function boardPage(kind: 'board' | 'excalidraw', lookOnly: boolean): Promise<string> {
  const { createElement, Suspense } = pwa('react') as { createElement: (...given: unknown[]) => unknown; Suspense: unknown };
  const { renderToReadableStream } = pwa('react-dom/server') as { renderToReadableStream: (page: unknown) => Promise<ReadableStream & { allReady: Promise<void> }> };
  const path = kind === 'board' ? 'docs/a.board.excalidraw' : 'docs/a.excalidraw';
  const client = { fetchResponse: async () => { throw new Error('nothing is read while the page is drawn'); }, lookOnly };
  const stream = await renderToReadableStream(createElement(Suspense, { fallback: null }, createElement(viewerFor(kind), { client, path, onDirty: () => {}, onOpen: () => {} })));
  await stream.allReady; // the viewer comes as its own file
  return (await new Response(stream).text()).replace(/<!--.*?-->/gu, '');
}
