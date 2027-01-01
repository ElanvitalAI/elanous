// The declaration lives in src: the command line reads it on machines that have no web packages, so nothing of React may stand beside it.
import { parseStudio, validatePublicStudios, type StudioDeclaration } from '../../../../src/plugins/core/studio';
import React from 'react';

export { parseStudio, validatePublicStudios, type StudioDeclaration };

declare const __webpack_require__: unknown;
declare const require: NodeRequire & { context(path: string, recursive: boolean, pattern: RegExp): { keys(): string[]; (key: string): { studio?: unknown } } };

/** Webpack discovers declarations at build time; Bun reads the same manifests in direct tests. */
export function bundledPublicStudios() {
  let manifests: Array<{ studio?: unknown }>;
  if (typeof __webpack_require__ !== 'undefined') {
    const context = require.context('../../../../plugins', true, /^\.\/[^/]+\/plugin\.json$/);
    manifests = context.keys().sort().map(key => context(key));
  } else {
    const folder = `${import.meta.dir}/../../../../plugins`;
    manifests = Array.from(new Bun.Glob('*/plugin.json').scanSync({ cwd: folder })).sort()
      .map(path => import.meta.require(`${folder}/${path}`) as { studio?: unknown });
  }
  const studios = manifests.flatMap(manifest => {
    if (manifest.studio === undefined) return [];
    const studio = parseStudio(manifest.studio);
    return studio.web ? [{ studio }] : [];
  });
  return validatePublicStudios(studios);
}


export function StudioPublicPage({ studio }: { studio: StudioDeclaration }) {
  const unavailable = studio.web?.availability === 'unavailable';
  return <main className="mx-auto max-w-4xl px-6 py-12">
    <p className="text-sm font-semibold uppercase tracking-widest">Elanous studios</p>
    <h1 className="mt-4 text-4xl font-bold">{studio.name.en}</h1>
    {unavailable ? <p role="status" className="mt-6 text-lg">This studio is no longer available.</p> : <>
      <p className="mt-4 text-lg">Explore {studio.name.en} in the Elanous app.</p>
      <div className="my-8 grid gap-4">{studio.web?.pictures.map((picture, i) =>
        <img key={picture} src={picture} alt={`${studio.name.en} studio illustration ${i + 1}`} className="w-full rounded-xl" />)}</div>
      <a className="inline-block rounded-lg bg-black px-5 py-3 font-semibold text-white" href="https://github.com/ElanvitalAI/elanous/releases">Install Elanous</a>
    </>}
  </main>;
}
