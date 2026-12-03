// DESKTOP-PANE-SPLIT — graphs/policies/*.yaml imported by a page: webpack hands over the text (next.config.ts asset/source),
// bun test the parsed document. The importer parses either (pane-split-state.ts parseDesktopPaneSplitPolicy).
// A script file (no import/export) rather than a .d.ts: the wildcard declaration stays global, and the changed-file tsc gate can emit it.
declare module '*.yaml' {
  const pack: unknown;
  export default pack;
}
