// DESIGN-DOC-EXCALIDRAW — the drawing package asks a public server for a font it does not find here. This build never does:
// the address becomes one of our own server, and a letter without a font is drawn with the computer's own.
const PUBLIC = '`https://esm.sh/';
module.exports = function excalidrawOffline(source) {
  return source.split(PUBLIC).join('`${globalThis.location?.origin ?? "http://localhost"}/app/excalidraw-assets/none/');
};
