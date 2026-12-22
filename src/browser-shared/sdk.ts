/** Browser schema discovery. Omit verb for all tools; pass e.g. "open" for one.
 * Returns MCP-shaped { name, description, inputSchema } rows backed by the runtime
 * catalog, identical to `eln browser schema [verb]`. No browser is opened.
 */
export { exportBrowserSchema } from '../tool-runtime/desktop-browser-runtimes.js';
