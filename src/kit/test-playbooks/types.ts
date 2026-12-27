import type { TestMachine } from '../test-machines/index.js';

export type PlaybookAction = 'app.open' | 'app.close' | 'type' | 'press' | 'menu' | 'click' | 'wait' | 'look' | 'shot';
export type StepState = 'ok' | 'wrong' | 'not-measured';
export type RunState = 'queued' | 'running' | 'ok' | 'wrong' | 'not-measured' | 'stopped' | 'lost';
export interface PlaybookStep { id: string; do: PlaybookAction; target?: Record<string, unknown>; text?: string; keys?: string | string[]; menu?: string; expect?: Record<string, unknown>; within_s?: number; shot?: boolean }
export interface TestPlaybook { schema: 'recipe@1'; kind: 'test'; id: string; title: { en: string; ko: string }; why: string; area: string; machines: string[]; needs?: Record<string, unknown>; inputs?: Record<string, { default?: unknown }>; steps: PlaybookStep[]; always?: Array<{ do: 'app.close' }> }
export interface PlaybookAppProcess { pid?: number; servicePid?: number; debugPort?: number; inspectorPort?: number; servicePort?: number; /** The commit of the build that really runs. */ commit?: string; stop?: () => Promise<void> | void }
export interface DriverContext { machine: TestMachine; runDir: string; log: (line: string) => void; input: Record<string, unknown>; app?: PlaybookAppProcess }
export interface PlaybookDriver { readonly name: string; readonly actions: readonly PlaybookAction[]; open?(ctx: DriverContext): Promise<void>; act?(action: PlaybookAction, step: PlaybookStep, ctx: DriverContext): Promise<unknown>; look?(step: PlaybookStep, ctx: DriverContext): Promise<unknown>; shot?(step: PlaybookStep, ctx: DriverContext): Promise<string | null>; close?(ctx: DriverContext): Promise<void> }
export interface StepEvent { step: string; state: StepState; seconds: number; expected?: unknown; seen?: unknown; picture?: string | null; says?: string }
export interface RunRow { id: string; playbook: string; state: RunState; commit: string; machine: string; by: string; started_at: string; seconds: number; replay_of?: string; first_wrong: { step: string; says: string } | null }
export interface RunRecord extends RunRow { pid: number; app_pid?: number; service_pid?: number; inputs: Record<string, unknown>; kind: string; ended_at?: string; playbook_hash: string }
export interface CheckIssue { line: number; message: string }
export interface CheckResult { ok: boolean; playbook?: TestPlaybook; issues: CheckIssue[]; source?: string }
export interface PlaybookRunnerOptions { root?: string; stateRoot?: string; now?: () => Date; pid?: number; by?: string; drivers?: Record<string, PlaybookDriver>; acquireMachine?: (ask: { kind: string; machineId?: string; purpose: string; asker: string }) => { row: TestMachine; reason: string; lease: unknown } | null; releaseMachine?: (id: string, asker: string) => void; startApp?: (input: { machine: TestMachine; commit: string; orNewest?: boolean; runDir: string; home: string }) => Promise<PlaybookAppProcess> | PlaybookAppProcess; commit?: string; onRunCreated?: (row: RunRecord) => void; runLimitMs?: number; }
