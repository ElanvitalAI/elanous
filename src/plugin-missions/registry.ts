// ── PX-4 P3 / PLUGIN-WF-MISSIONS-TO-IR: MissionRegistry thin facade over canonical Graph IR (`runGraph`) ──
// Legacy standalone evaluator tick loop is retired; every mission tick lowers to Graph IR and runs via `runGraph`.

import type { PluginStateApi } from '../plugin-state/api.js';
import { runPluginMissionTickViaGraph } from '../plugins/core/graph-ir-unit.js';
import {
  MISSION_DEFAULTS,
  type MissionDefinition,
  type MissionState,
} from './types.js';

export const PLUGIN_MISSIONS_IR_LOWERED = true;

export interface MissionRegistration {
  pluginId: string;
  pluginDir: string;
  def: MissionDefinition;
  stateApi?: PluginStateApi;
}

interface ActiveMission {
  reg: MissionRegistration;
  state: MissionState;
  lastEvaluatedTurn: number;
  startedAtTurn: number;
}

export interface TickOpts {
  now?: number;
  onStderr?: (line: string) => void;
}

function stateKey(missionId: string): string {
  return `mission:${missionId}:state`;
}

export class MissionRegistry {
  private entries = new Map<string, ActiveMission>();

  register(r: MissionRegistration): () => void {
    if (this.entries.has(r.def.id)) {
      throw new Error(`mission '${r.def.id}' already registered`);
    }
    const state: MissionState = {
      missionId: r.def.id,
      pluginId: r.pluginId,
      iteration: 0,
      status: r.def.autostart ? 'running' : 'idle',
      startedAt: r.def.autostart ? Date.now() : 0,
      history: [],
    };
    this.entries.set(r.def.id, {
      reg: r,
      state,
      lastEvaluatedTurn: -1,
      startedAtTurn: r.def.autostart ? 0 : -1,
    });
    return () => { this.dispose(r.def.id); };
  }

  dispose(missionId: string): void {
    this.entries.delete(missionId);
  }

  list(): MissionDefinition[] {
    return [...this.entries.values()].map(e => e.reg.def);
  }

  active(): MissionDefinition[] {
    return [...this.entries.values()]
      .filter(e => e.state.status === 'running')
      .map(e => e.reg.def);
  }

  state(missionId: string): MissionState | null {
    const e = this.entries.get(missionId);
    return e ? structuredClone(e.state) : null;
  }

  async start(missionId: string, turnNumber = 0): Promise<void> {
    const e = this.entries.get(missionId);
    if (!e) throw new Error(`mission '${missionId}' not registered`);
    e.state = {
      missionId,
      pluginId: e.reg.pluginId,
      iteration: 0,
      status: 'running',
      startedAt: Date.now(),
      history: [],
    };
    e.startedAtTurn = turnNumber;
    e.lastEvaluatedTurn = -1;
    await this.persist(e);
  }

  abort(missionId: string, reason?: string): void {
    const e = this.entries.get(missionId);
    if (!e) return;
    if (e.state.status === 'running') {
      e.state.status = 'aborted';
      e.state.endedAt = Date.now();
      if (reason) e.state.lastResult = { done: false, error: reason };
      void this.persist(e);
    }
  }

  async tick(turnNumber: number, opts: TickOpts = {}): Promise<MissionDefinition[]> {
    const running: MissionDefinition[] = [];
    for (const e of this.entries.values()) {
      if (e.state.status !== 'running') continue;
      const cadence = e.reg.def.cadence?.everyNTurn
        ?? MISSION_DEFAULTS.cadenceEveryNTurn;
      const since = turnNumber - Math.max(0, e.startedAtTurn);
      if (since % cadence !== 0) {
        running.push(e.reg.def);
        continue;
      }
      if (e.lastEvaluatedTurn === turnNumber) {
        running.push(e.reg.def);
        continue;
      }
      e.lastEvaluatedTurn = turnNumber;
      const ticked = await runPluginMissionTickViaGraph({
        def: e.reg.def,
        pluginDir: e.reg.pluginDir,
        state: e.state,
        now: opts.now ?? Date.now(),
        ...(opts.onStderr ? { onStderr: opts.onStderr } : {}),
      });
      e.state = ticked.state;
      if (e.state.status === 'running') running.push(e.reg.def);
      await this.persist(e);
    }
    return running;
  }

  private async persist(e: ActiveMission): Promise<void> {
    if (!e.reg.stateApi) return;
    try {
      await e.reg.stateApi.persist(stateKey(e.reg.def.id), e.state, { scope: 'project' });
    } catch (err) {
      console.warn(`[mission:${e.reg.def.id}] persist failed:`, (err as Error).message);
    }
  }

  snapshot(): MissionState[] {
    return [...this.entries.values()].map(e => structuredClone(e.state));
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number { return this.entries.size; }
}

export const globalMissionRegistry = new MissionRegistry();
