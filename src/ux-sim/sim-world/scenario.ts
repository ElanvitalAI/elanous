// Scene-facing types with no registry import. types.ts discovers every world pack
// at module load, and that pull kills a pregate worker (CalledProcessError, no
// failed step) when a new scene is the only import on the gate path.

export type SimWorldEngine = 'legacy' | 'graph';

export interface SimWorldRecorder {
  event(name: string, data?: unknown): void;
}

export interface SimWorldDeviceContext {
  readonly world: string;
  readonly scenarioId: string;
  readonly seed: number;
  readonly engine: SimWorldEngine;
  readonly universeRoot: string;
  readonly recorder: SimWorldRecorder;
}

export interface SimWorldScenarioContext extends SimWorldDeviceContext {
  readonly random: () => number;
  device<T>(id: string): T;
  readonly only?: string;
}

export type SimWorldScenarioOutcome = { readonly ok: true } | { readonly ok: false; readonly diff: string; readonly reason?: string };

export interface SimWorldScenario {
  readonly id: string;
  readonly title: string;
  readonly devices?: readonly string[];
  readonly engines?: readonly SimWorldEngine[];
  run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome>;
}
