import { browserTools, type BrowserArguments } from './generated.js';
export type { BrowserArguments } from './generated.js';
export type BrowserVerb = keyof BrowserArguments;
export type BrowserResult = Readonly<Record<string, unknown>> & { readonly ok: boolean };
/** Adapt an existing tool transport; authentication and consent stay with that runtime. */
export type BrowserTransport = (tool: typeof browserTools[BrowserVerb], args: Record<string, unknown>) => Promise<BrowserResult>;
export type BrowserClient = {
  readonly [V in BrowserVerb]: (...args: {} extends BrowserArguments[V]
    ? [args?: BrowserArguments[V]] : [args: BrowserArguments[V]]) => Promise<BrowserResult>;
};

export function createBrowser(transport: BrowserTransport): BrowserClient {
  return Object.freeze(Object.fromEntries(Object.entries(browserTools).map(([verb, tool]) => [
    verb, (args: Record<string, unknown> = {}) => transport(tool, args),
  ]))) as unknown as BrowserClient;
}
