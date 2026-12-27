// Type-only leaf for the plugin task contract (CHAIN-CUT-2). manifest.ts and task-service.ts re-export these;
// plugins/core/types.ts imports from here so the plugin type surface never pulls the manifest parser or task runtime into a program.
import type { ExecutionSurfaceSpec } from '../../display/execution-surface-types.js';

export interface PluginTaskContribution {
  id: string;
  label?: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  kind?: 'pty' | 'batch' | 'background';
  reveal?: 'always' | 'silent' | 'never';
  hide?: 'always' | 'never' | 'onSuccess';
  placement?: 'preview' | 'scratch' | 'modal' | 'split';
  allowConcurrentRuns?: boolean;
  reevaluateContext?: boolean;
  requiresTrust?: boolean;
  /** Requests on-device model execution; never fall back to a shell or remote model. */
  local?: boolean;
  /** A local task's input and explicit minimum model requirements. */
  localModel?: { prompt: string; minContextTokens: number; capabilities?: string[] };
}

export interface PluginTaskRunOptions {
  cwd?: string;
  args?: string[];
  env?: Record<string, string>;
  focus?: boolean;
  placement?: ExecutionSurfaceSpec['placement'];
  reveal?: PluginTaskContribution['reveal'];
  /** Optional user input appended to a local-model task prompt. */
  input?: string;
}
