/** Isolated onboarding model. No production host, network, filesystem, or catalog adapters exist here. */
export type Detection = { os: string; cpus: number; ramBytes: number; container: 'docker' | 'podman' | 'none'; wsl: boolean; windowsPeer?: string };
export type Step = 'detect' | 'sanitize' | 'pregate' | 'pod';
export type OnboardResult =
  | { outcome: 'registered'; host: string; receipt: { ledger: true; els: true; pregatePool: true; simulated: true } }
  | { outcome: 'incident'; host: string; step: Step; reason: string; simulated: true };

/** Simulated host inputs only: no caller-supplied actuator or persistent root. */
export interface SimulatedHost {
  detection: Detection;
  sanitizePass: boolean;
  pregatePass: boolean;
  podPass?: boolean;
}
export class OnboardSimulation {
  readonly #hosts: Map<string, SimulatedHost>;
  readonly #registered = new Map<string, Detection>();
  readonly #els = new Set<string>();
  readonly #pregatePool = new Set<string>();
  membership(host: string): { ledger: boolean; els: boolean; pregatePool: boolean } {
    return { ledger: this.#registered.has(host), els: this.#els.has(host), pregatePool: this.#pregatePool.has(host) };
  }
  constructor(hosts: Record<string, SimulatedHost>) { this.#hosts = new Map(Object.entries(structuredClone(hosts))); }
  registered(host: string): Detection | undefined { const v = this.#registered.get(host); return v && structuredClone(v); }
  run(message: string): OnboardResult {
    const match = /^res:onboard:([a-z0-9][a-z0-9-]{0,62})$/.exec(message);
    if (!match) throw new Error('invalid onboarding request');
    const host = match[1]!;
    const incident = (step: Step, reason: string): OnboardResult => ({ outcome: 'incident', host, step, reason, simulated: true });
    const input = this.#hosts.get(host);
    if (!input) return incident('detect', 'host not found in simulation');
    const d = input.detection;
    if (!d || typeof d.os !== 'string' || !d.os || !Number.isInteger(d.cpus) || d.cpus < 1 || !Number.isFinite(d.ramBytes) || d.ramBytes <= 0 || !['docker', 'podman', 'none'].includes(d.container) || typeof d.wsl !== 'boolean') return incident('detect', 'invalid detection');
    if (input.sanitizePass !== true) return incident('sanitize', 'sanitization failed');
    if (input.pregatePass !== true) return incident('pregate', 'light pregate failed');
    if (d.container !== 'none' && input.podPass !== true) return incident('pod', 'pod pregate failed or missing');
    this.#registered.set(host, structuredClone(d));
    this.#els.add(host);
    this.#pregatePool.add(host);
    return { outcome: 'registered', host, receipt: { ledger: true, els: true, pregatePool: true, simulated: true } };
  }
}
