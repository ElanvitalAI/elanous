import { SubmitRefused, type GenPhase, type GenProvider } from './gen-job.js';
import type { DesignSystem } from '../design/design-systems.js';

export type DesignKind = 'screen' | 'deck' | 'image';
export type DesignTheme = Pick<DesignSystem, 'id' | 'name' | 'swatch' | 'fonts'>;
export const DEFAULT_DESIGN_THEME: DesignTheme = {
  id: 'default', name: 'Default theme',
  swatch: { bg: '#ffffff', fg: '#171717', accent: '#315efb' },
  fonts: { display: 'sans-serif', body: 'sans-serif' },
};

/** The device owns durable job state; IDs must remain valid across runner restarts. */
export interface DesignGenPorts {
  findSystem(id: string): Promise<DesignTheme | null>;
  submit(input: { kind: DesignKind; ask: string; theme: DesignTheme; defaultTheme: boolean }): Promise<{ jobId: string }>;
  poll(jobId: string): Promise<GenPhase>;
  fetch(resultId: string): Promise<{ bytes: Uint8Array; mime: string }>;
  cost(jobId: string): Promise<{ usd: number | null; credits: number | null; payer: string }>;
}

export function designGenProvider(ports: DesignGenPorts): GenProvider {
  return {
    name: 'design',
    async submit(input) {
      if ((input.kind !== 'screen' && input.kind !== 'deck' && input.kind !== 'image') || typeof input.ask !== 'string' || !input.ask.trim() || (input.systemId !== undefined && (typeof input.systemId !== 'string' || !input.systemId.trim()))) {
        throw new SubmitRefused('A design kind and request are required');
      }
      const selected = typeof input.systemId === 'string' ? await ports.findSystem(input.systemId) : null;
      if (input.systemId && !selected) throw new SubmitRefused('Design system not found');
      return ports.submit({ kind: input.kind, ask: input.ask, theme: selected ?? DEFAULT_DESIGN_THEME, defaultTheme: !selected });
    },
    poll: id => ports.poll(id),
    fetch: id => ports.fetch(id),
    cost: id => ports.cost(id),
  };
}
