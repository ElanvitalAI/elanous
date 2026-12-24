// GEN3D-VIEWER-FILE-URL — a practice result opened as file:// cannot fetch a sibling .glb
// (the browser blocks it). Embed a GLB that fits the policy cap as a data URI. Above the cap,
// tell the reader to open the folder through a local static server. A missing GLB is a reason,
// never a blank page. No customer names, no host literals.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { propPolicy } from './gen3d-props.js';
import { modelViewerBundle } from './model-viewer-bundle.js';

export const VIEWER_FILE = 'viewer.html';
const DATA_URI_CAP = propPolicy.maxBytes;

export type ViewerPage =
  | { readonly kind: 'embedded'; readonly html: string; readonly modelName: string }
  | { readonly kind: 'local-door'; readonly html: string; readonly modelName: string; readonly reason: 'over-cap' }
  | { readonly kind: 'missing'; readonly html: string; readonly reason: 'no-glb' };

const page = (body: string, title: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;margin:2rem;color:#111}model-viewer{display:block;width:min(100%,720px);height:480px;background:#eee}p.reason{max-width:42rem}</style>
</head><body>${body}
<script type="module" src="data:text/javascript;base64,${Buffer.from(modelViewerBundle).toString('base64')}"></script>
<script type="module">
const root = document.querySelector('[data-viewer]');
const src = root && (root.getAttribute('data-src') || (/^https?:$/.test(location.protocol) && root.getAttribute('data-sibling')));
if (src) {
  root.textContent = '';
  const view = document.createElement('model-viewer');
  view.setAttribute('src', src);
  view.setAttribute('alt', root.getAttribute('data-name') || 'model');
  view.setAttribute('camera-controls', '');
  view.setAttribute('data-loaded', 'pending');
  view.addEventListener('load', () => view.setAttribute('data-loaded', 'yes'));
  view.addEventListener('error', () => view.setAttribute('data-loaded', 'no'));
  root.append(view);
}
</script></body></html>
`;

/** Build the viewer page for one GLB buffer. `bytes` null means the file was not there. */
export function renderGen3dViewer(input: { readonly name: string; readonly bytes: Buffer | null }): ViewerPage {
  const name = basename(input.name || 'model.glb');
  if (!input.bytes) {
    return {
      kind: 'missing',
      reason: 'no-glb',
      html: page(`<p class="reason" data-viewer-reason="no-glb">No GLB next to this page, so there is no model to show.</p>`, '3D result'),
    };
  }
  if (input.bytes.byteLength > DATA_URI_CAP) {
    return {
      kind: 'local-door',
      reason: 'over-cap',
      modelName: name,
      html: page(
        `<p class="reason" data-viewer-reason="over-cap" data-model="${name}">${name} is larger than the inline limit. Open this folder with a local static server, then open ${VIEWER_FILE} from that address.</p><div data-viewer data-name="${name}" data-sibling="${encodeURIComponent(name)}"></div>`,
        '3D result',
      ),
    };
  }
  const uri = `data:model/gltf-binary;base64,${input.bytes.toString('base64')}`;
  return {
    kind: 'embedded',
    modelName: name,
    html: page(
      `<div data-viewer data-name="${name}" data-src="${uri}" data-loaded="pending"></div>`,
      '3D result',
    ),
  };
}

/** Read `<dir>/<name>.glb` (or a missing file) and write viewer.html beside it. */
export function writeGen3dViewer(dir: string, glbName: string): ViewerPage {
  const file = join(dir, basename(glbName));
  let bytes: Buffer | null = null;
  try { bytes = readFileSync(file); } catch { bytes = null; }
  const pageResult = renderGen3dViewer({ name: basename(file), bytes });
  writeFileSync(join(dirname(file), VIEWER_FILE), pageResult.html);
  return pageResult;
}
