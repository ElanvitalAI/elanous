export type Level = 'L0' | 'L1' | 'L2a' | 'L2b' | 'L3';
export type Pool = { needs: { verbs: string[]; level?: Level; os?: 'any' | 'linux' | 'darwin' | 'windows'; brain?: 'fast' | 'code' | 'deep'; tools?: string[]; heavy?: boolean }; only?: string[] };
type Reducer = { body?: string; strategy: 'concat' | 'aggregate' | 'merge-patch'; checks?: string[] };
type Replica = { body: string; replicas: number; prompt?: string };
type TopologyBase =
  | { pattern: 'map-reduce'; map: { body: string; over: { items?: unknown[] | string; groups?: string[][]; glob?: string; fromNode?: string; groupBy?: 'dir' | 'file' | 'tsc-root' }; shardSize?: number; measure?: boolean; maxShards: number; prompt?: string; argv?: string[] }; reduce: Reducer }
  | { pattern: 'race'; map: Replica; reduce: { strategy: 'first-ok' } }
  | { pattern: 'vote'; map: Replica; reduce: { strategy: 'k-of-n'; k: number; judge: string } }
  | { pattern: 'teammates'; captain: { body: string }; roles: { name: string; body: string; count?: number; handoffTo?: string; independentOf?: string }[] }
  | { pattern: 'pipeline'; stages: { name: string; body: string; gate?: string }[] }
;
export type Topology = TopologyBase
  | (Omit<Extract<TopologyBase, {pattern: 'map-reduce'}>, 'pattern'> & {pattern: 'orchestrator-workers'})
  | (Omit<Extract<TopologyBase, {pattern: 'pipeline'}>, 'pattern'> & {pattern: 'sequential'})
  | { pattern: 'handoff'; agents: { name: string; body: string; scope: string }[]; first: string; maxHandoffs: number }
  | { pattern: 'generator-verifier'; make: { body: string }; verify: { body: string; checks: string[] }; maxRounds: number }
  | { pattern: 'group-chat'; members: { name: string; body: string; standsFor?: string }[]; chair: string; maxTurns: number; decide: string }
  | { pattern: 'blackboard'; tasks: (string | { name: string; waitsFor?: string[] })[]; workers: { name: string; body: string }[]; claimFor: string };
export interface UnionSpec {
  apiVersion: 'elanous/v1'; kind: 'Union'; metadata: { name: string; cell?: string; version?: number }; status?: Record<string, never>;
  spec: { goal: string; bodies: Record<string, Pool>; topology: Topology;
    scope?: { paths: string[]; risk?: 'low' | 'medium' | 'high' };
    placement?: { from?: 'guardian'; spot?: 'prefer' | 'avoid' | 'only'; spread?: { minHosts?: number; minBodyKinds?: number } };
    budgets: { wall: string; gbHours: number; members: number; pace: { maxShare: number } };
    failure: { retry: number; ladderUp: number; relay?: boolean; partial?: 'fallback' | 'refuse' | 'pass' };
    output?: { kind: 'pr' | 'report' | 'receipt'; pr?: { title?: string; draft?: boolean }; receipt?: 'ledger'; ground?: 'repository' | 'given' };
  };
}
export interface UnionRow { path: string; code: 'schema' | 'lint' | 'clamp' | 'policy'; message: string; line?: number; fix?: string[] }
