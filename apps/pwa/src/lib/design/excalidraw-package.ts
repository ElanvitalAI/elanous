// The Excalidraw package with our own fonts: loaded once, when a drawing is first opened or made. Nothing of it comes from the internet.
export type Lib = typeof import('@excalidraw/excalidraw');

const ASSETS = '/app/excalidraw-assets/';
const LATIN = `${ASSETS}fonts/Excalifont/Excalifont-Regular-a88b72a24fb54c9f94e3b5fdaa7481c9.woff2`;
const KOREAN = 'U+1100-11FF, U+3130-318F, U+AC00-D7A3';
const FONT_WAIT_MS = 4000; // not-policy: the page opens without the hand font rather than not at all

/** For letters its own fonts do not have the package takes «Xiaolai» from a site on the internet, and a picture is not finished before that has answered.
 *  Those letters come from our Korean font, and every address outside is left out. */
export function keepFontsHere(korean: string): void {
  const Own = window.FontFace;
  window.FontFace = new Proxy(Own, { construct: (face, [family, source, more]: ConstructorParameters<typeof FontFace>) => {
    const here = typeof source !== 'string' || !source.includes('//esm.sh/') ? source : family === 'Xiaolai' ? korean : source.split(', ').filter((one) => !one.includes('//esm.sh/')).join(', ');
    return new face(family, here, more);
  } });
}

let ready: Promise<Lib> | undefined;
/** The package, and the letters of its hand fonts: they are there before a word is measured. */
export function library(): Promise<Lib> {
  return ready ??= (async () => {
    (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = ASSETS;
    const korean = `url(${ASSETS}korean/Gaegu-Hangul.woff2) format('woff2')`;
    keepFontsHere(korean);
    const faces = [
      ...['Excalifont', 'Virgil'].map((family) => new FontFace(family, korean, { unicodeRange: KOREAN, display: 'swap' })),
      new FontFace('Excalifont', `url(${LATIN}) format('woff2')`, { unicodeRange: 'U+20-7E', display: 'swap' }),
    ];
    for (const face of faces) document.fonts.add(face);
    const letters = Promise.all(faces.map((face) => face.load())).catch(() => undefined);
    const [lib] = await Promise.all([
      import('@excalidraw/excalidraw'),
      Promise.race([letters, new Promise((done) => setTimeout(done, FONT_WAIT_MS))]), // wait-reason: a slow font does not keep the page shut
    ]);
    return lib;
  })().catch((error: unknown) => { ready = undefined; throw error; });
}
