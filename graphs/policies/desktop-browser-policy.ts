// The shipped browser policy is assembled at build time so Bun bundles every part.
// Keep sections disjoint: each module owns its top-level keys.
import base from './desktop-browser.yaml';
import oauth from './desktop-browser-oauth.yaml';
import extensions from './desktop-browser-extensions.yaml';

export default { ...base, ...oauth, ...extensions };
