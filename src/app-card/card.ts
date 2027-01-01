import type { GradeDisplay } from './grade.js';
import type { ShownInstantAiUsage } from '../instant-apps/ai-usage.js';
import type { PlanLine } from './plan-lines.js';

export type AppKind = 'page' | 'site' | 'service' | 'worker' | 'job';
export type AppState = 'draft' | 'preview' | 'live' | 'checking' | 'restarting' | 'asleep' | 'stopped' | 'put-away' | 'failing';

import type { AppProtectionStatus } from '../nexus/apps/app-protection.js';

export interface AppCard {
  readonly id: string;
  readonly grade?: GradeDisplay;
  readonly title: string;
  readonly kind: AppKind;
  readonly state: AppState;
  readonly liveVersion: string | null;
  readonly address: string | null;
  readonly previewAddress: string | null;
  readonly previewVersion?: { readonly version: number; readonly base: number; readonly sha: string };
  readonly previewVersions?: readonly { readonly version: number; readonly base: number; readonly sha: string; readonly address: string }[];
  readonly runtimeLocation: string | null;
  readonly changedAt: string | null;
  readonly restartsToday?: number;
  readonly workCounts?: { readonly remaining: number; readonly failed: number };
  readonly availableActions: readonly string[];
  readonly protection?: Readonly<Record<'preview' | 'live', AppProtectionStatus>>;
  readonly versionCount: number;
  readonly instantAiUsage?: ShownInstantAiUsage;
  /** Read-only plan and usage facts shown before a publication confirmation. */
  readonly planLines?: readonly PlanLine[];
  readonly reason?: string;
}
