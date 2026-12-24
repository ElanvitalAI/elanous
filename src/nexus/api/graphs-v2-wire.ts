// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP — the wire shapes of the v2 door (src/nexus/api/graphs-v2-api.ts), shared by the PWA
// client (apps/pwa/src/nexus/client.ts) and the canvas session (graph-v2-session.ts). Types only, no imports: the root
// tsconfig and the PWA tsconfig both read this file the same way (no path alias).
export interface GraphV2Version { id: string; hash: string; yaml: string; /** graph-layout/v1 sidecar text (absent = auto-placement). */ layout?: string }
export interface GraphV2CheckResponse { ok: boolean; issues: Array<{ check: string; path: string; message: string }> }
export interface GraphV2HistoryRow {
  seq: number; action: 'apply' | 'rollback'; graphId: string; fromHash: string; toHash: string;
  by: string; what: string; why: string; rollback: { toHash: string; command: string }; undoes?: number; at: string;
}
export type GraphV2ApplyResponse =
  | { ok: true; changed: true; hash: string; row: GraphV2HistoryRow }
  | { ok: true; changed: false; hash: string; seeded?: boolean };
export interface GraphImportDropResponse {
  format: string;
  graphYaml: string | null;
  nodes: string[];
  report: { format: string; mapped: string[]; manual: Array<{ node: string | null; reason: string }>; dropped: string[]; rejected: string | null };
  badges: Array<{ nodeId: string | null; text: string }>;
}

/** The v2 door as a client sees it (NexusClient implements it). */
export interface GraphV2Client {
  listGraphsV2(): Promise<{ graphs: Array<{ id: string; hash: string }> }>;
  getGraphV2(id: string): Promise<GraphV2Version>;
  getGraphV2History(id: string): Promise<{ id: string; rows: GraphV2HistoryRow[]; undo?: boolean }>;
  applyGraphV2(id: string, body: { baseYaml: string; nextYaml: string; why?: string }): Promise<GraphV2ApplyResponse>;
  rollbackGraphV2(id: string, body: { toHash?: string; row?: number; why?: string }): Promise<{ ok: true; changed: boolean; hash: string; yaml: string }>;
  importGraphDrop(file: { name: string; text: string }): Promise<GraphImportDropResponse>;
  checkGraphV2(id: string, body: { nextYaml: string; baseYaml?: string }): Promise<GraphV2CheckResponse>;
  putGraphV2Layout(id: string, layout: string | null, hash?: string): Promise<{ ok: boolean; id: string; hash?: string; layout: string | null }>;
}
