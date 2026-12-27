// The declaration lives in src: the command line reads it on machines that have no web packages, so nothing of React may stand beside it.
import { parseStudio, validatePublicStudios, type StudioDeclaration } from '../../../../src/plugins/core/studio';
import React from 'react';
import atelier from '../../../../plugins/atelier-studio/plugin.json';
import developer from '../../../../plugins/developer/plugin.json';

export { parseStudio, validatePublicStudios, type StudioDeclaration };

/** Browser-safe declarations; the catalog test checks these against every bundled manifest. */
export function bundledPublicStudios() {
  return validatePublicStudios([atelier, developer].map(manifest => ({ studio: parseStudio(manifest.studio) })));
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
