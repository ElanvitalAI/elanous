import type { MissionStep, MissionSummary } from './side-mission.js';

/** DESKTOP-MISSION-WORKBENCH: presentation data for one existing els pane. */
export interface MissionWorkbenchSession {
  readonly pane: string;
  readonly startedAt: number;
  readonly goal: string;
  readonly steps: readonly Readonly<MissionStep>[];
  readonly currentStep?: number;
  readonly commands: number;
  readonly artifacts?: readonly string[];
  readonly endedAt?: number;
  readonly recording: 'idle' | 'recording' | 'saved';
  readonly recordingStartedAt?: number;
  readonly recordingEndedAt?: number;
  readonly approvals: readonly { readonly id: string; readonly title: string }[];
}

export interface MissionWorkbenchListing {
  readonly sideMissions?: Readonly<Record<string, MissionSummary & {
    readonly startedAt: number;
    readonly steps: readonly Readonly<MissionStep>[];
    readonly recording: MissionWorkbenchSession['recording'];
    readonly recordingStartedAt?: number;
    readonly recordingEndedAt?: number;
    readonly artifacts?: readonly string[];
    readonly endedAt?: number;
  }>>;
  readonly completedSideMissions?: MissionWorkbenchListing['sideMissions'];
  readonly sideAsks?: readonly { readonly id: string; readonly title: string; readonly shell: string }[];
}

export type MissionWorkbenchProjection = (listing: MissionWorkbenchListing) => readonly MissionWorkbenchSession[];

export const projectMissionWorkbench: MissionWorkbenchProjection = (listing) =>
  Object.entries({ ...listing.completedSideMissions, ...listing.sideMissions }).flatMap(([pane, mission]) => {
    // Older els servers only return a progress counter.
    if (!mission.steps || mission.startedAt === undefined) return [];
    return [{
      pane, startedAt: mission.startedAt, goal: mission.goal, steps: mission.steps,
      ...(mission.current ? { currentStep: mission.current.index } : {}),
      commands: mission.commands, recording: mission.recording,
      ...(mission.recordingStartedAt === undefined ? {} : { recordingStartedAt: mission.recordingStartedAt }),
      ...(mission.recordingEndedAt === undefined ? {} : { recordingEndedAt: mission.recordingEndedAt }),
      ...(mission.endedAt === undefined ? {} : { endedAt: mission.endedAt }),
      ...(mission.artifacts?.length ? { artifacts: mission.artifacts } : {}),
      approvals: (listing.sideAsks ?? []).filter(card => card.shell === pane).map(({ id, title }) => ({ id, title })),
    }];
  });
