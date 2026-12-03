// Type-only leaf for the execution-surface contract (CHAIN-CUT-2). execution-surface.ts (the factory) re-exports these;
// type modules such as plugins/core/types.ts import from here so they never pull the PTY/preview runtime into a program.
import type { DisplaySurface, RenderCtx, SurfaceId } from './types.js';

export type ExecutionMode = 'pty' | 'batch';
export type ExecutionPlacement = 'preview' | 'scratch' | 'modal' | 'split';

export interface ExecutionSurfaceSpec {
  id?: SurfaceId;
  mode?: ExecutionMode;
  command?: string;
  cwd: string;
  title?: string;
  focus?: boolean;
  placement?: ExecutionPlacement;
  cols?: number;
  rows?: number;
  shell?: string;
  env?: Record<string, string>;
  termName?: string;
}

export interface ExecutionTerminal {
  start(): void;
  stop(): void;
  resize(cols: number, rows: number): void;
  write(bytes: string): void;
  render(focused?: boolean): string;
  readonly isAlive: boolean;
}

export interface ExecutionSurfaceHandle {
  id: SurfaceId;
  surface: DisplaySurface;
  terminal: ExecutionTerminal;
  start(): void;
  stop(): void;
  resize(cols: number, rows: number): void;
  write(bytes: string): void;
  render(ctx: RenderCtx): string[];
  dispose(): void;
}
