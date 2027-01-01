import type { DaemonClient } from './daemon-client';

export type PlaybookTitle = string | { en: string; ko: string };
export type PlaybookInput = { default?: string | number | boolean };
export type PlaybookStep = { id: string; do: string; says?: string };
export type RunState = 'queued' | 'running' | 'ok' | 'wrong' | 'not-measured' | 'stopped' | 'lost';

export interface PlaybookRow {
  id: string;
  title: PlaybookTitle;
  why: string;
  area: string;
  machines: string[];
  inputs: Record<string, PlaybookInput>;
  steps: PlaybookStep[];
  last: RunRow | null;
}

export interface MachineRow { id: string; kind: string; free: boolean; why?: string }
export interface MissingTool { driver: string; action: string }
export interface PlaybooksResponse { playbooks: PlaybookRow[]; machines: MachineRow[]; missing: MissingTool[] }
export interface RunRow {
  id: string;
  playbook: string;
  state: RunState;
  commit: string;
  machine: string;
  by: string;
  started_at: string;
  seconds: number;
  replay_of: string | null;
  first_wrong: { step: string; says: string } | null;
}
export interface StepRow {
  id: string;
  state: RunState;
  seconds: number;
  expected?: unknown;
  seen?: unknown;
  says?: string;
  shot: string | null;
}
export interface RunDetail { run: RunRow; steps: StepRow[]; log: { from: number; lines: string[] }; next: number }

export interface StartPlaybookRequest {
  playbook?: string;
  machine?: string;
  kind?: string;
  commit?: string;
  inputs?: Record<string, string | number | boolean>;
  replay_of?: string;
}

export async function readPlaybooks(client: Pick<DaemonClient, 'fetchResponse'>): Promise<PlaybooksResponse> {
  const response = await client.fetchResponse('/v1/playbooks');
  if (!response.ok) throw new Error(`playbooks list failed: ${response.status}`);
  const body = await response.json() as Partial<PlaybooksResponse>;
  if (!Array.isArray(body.playbooks) || !Array.isArray(body.machines) || !Array.isArray(body.missing)) throw new Error('invalid playbooks response');
  return { ...body, playbooks: body.playbooks.map((row) => ({ ...row, steps: row.steps.map((step) => ({ ...step, says: saysText(step.says) })) })) } as PlaybooksResponse;
}

/** What a step expects, as one line to read: the recipe holds an object (`visible`, `contains`, `absent`, …), never a text to draw. */
export function saysText(says: unknown): string | undefined {
  if (says === undefined || says === null || typeof says === 'string') return says ?? undefined;
  if (typeof says !== 'object') return String(says);
  const thing = (value: unknown): string => {
    if (!value || typeof value !== 'object') return String(value);
    const { name, mark, role } = value as { name?: unknown; mark?: unknown; role?: unknown };
    return name !== undefined ? `«${String(name)}»` : mark !== undefined ? String(mark) : role !== undefined ? String(role) : JSON.stringify(value);
  };
  return Object.entries(says).map(([key, value]) => value === true ? key : `${key}: ${thing(value)}`).join(' · ') || undefined;
}

export async function startPlaybook(client: Pick<DaemonClient, 'fetchResponse'>, request: StartPlaybookRequest): Promise<{ run: RunRow }> {
  const response = await client.fetchResponse('/v1/playbooks/runs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error(`playbook run failed: ${response.status}`);
  return await response.json() as { run: RunRow };
}

export async function listPlaybookRuns(client: Pick<DaemonClient, 'fetchResponse'>, playbook: string, before?: string, limit = 50): Promise<{ runs: RunRow[] }> {
  const params = new URLSearchParams({ playbook, limit: String(limit) });
  if (before) params.set('before', before);
  const response = await client.fetchResponse(`/v1/playbooks/runs?${params.toString()}`);
  if (!response.ok) throw new Error(`playbook runs failed: ${response.status}`);
  return await response.json() as { runs: RunRow[] };
}

export async function readPlaybookRun(client: Pick<DaemonClient, 'fetchResponse'>, id: string, after = 0): Promise<RunDetail> {
  const response = await client.fetchResponse(`/v1/playbooks/runs/${encodeURIComponent(id)}?after=${Math.max(0, after)}`);
  if (!response.ok) throw new Error(`playbook run detail failed: ${response.status}`);
  const body = await response.json() as RunDetail;
  // The kept step rows carry their name as `step`; the page finds a step by `id`.
  return { ...body, steps: body.steps.map((row) => ({ ...row, id: row.id ?? (row as unknown as { step: string }).step })) };
}

export function playbookShotPath(runId: string, name: string): string {
  return `/v1/playbooks/runs/${encodeURIComponent(runId)}/shots/${encodeURIComponent(name)}`;
}

export async function stopPlaybookRun(client: Pick<DaemonClient, 'fetchResponse'>, id: string): Promise<void> {
  const response = await client.fetchResponse(`/v1/playbooks/runs/${encodeURIComponent(id)}/stop`, { method: 'POST' });
  if (!response.ok) throw new Error(`playbook stop failed: ${response.status}`);
}

export type NightlySummary = { night: string; state: 'measured'; changes: { recipe: string; system: 'windows' | 'mac'; before: string; after: string }[]; notMeasured: { recipe: string; system: 'windows' | 'mac'; reason: string }[] } | { night: string; state: 'not-measured'; reason: string } | { night: string; state: 'pending' };
export async function readNightlySummary(client: Pick<DaemonClient, 'fetchResponse'>): Promise<NightlySummary | null> {
  const response = await client.fetchResponse('/v1/playbooks/nightly');
  if (!response.ok) throw new Error(`nightly results failed: ${response.status}`);
  const body = await response.json() as { night: NightlySummary | null };
  return body.night;
}

export interface PlaybookPair { id: string; playbook: string; windows: string; mac: string }
export async function listPlaybookPairs(client: Pick<DaemonClient, 'fetchResponse'>): Promise<PlaybookPair[]> {
  const response = await client.fetchResponse('/v1/playbooks/pairs');
  if (!response.ok) throw new Error(`playbook pairs failed: ${response.status}`);
  return (await response.json() as { pairs: PlaybookPair[] }).pairs;
}
export async function readPlaybookPair(client: Pick<DaemonClient, 'fetchResponse'>, id: string): Promise<PlaybookPair> {
  const response = await client.fetchResponse(`/v1/playbooks/pairs/${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error(`playbook pair failed: ${response.status}`);
  return (await response.json() as { pair: PlaybookPair }).pair;
}
export async function createPlaybookPair(client: Pick<DaemonClient, 'fetchResponse'>, windows: string, mac: string): Promise<PlaybookPair> {
  const response = await client.fetchResponse('/v1/playbooks/pairs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ windows, mac }) });
  if (!response.ok) throw new Error(`playbook pair creation failed: ${response.status}`);
  return (await response.json() as { pair: PlaybookPair }).pair;
}
