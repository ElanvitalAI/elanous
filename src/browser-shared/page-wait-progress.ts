// The shape alone: the web screens read this file, and must not pull the browser hand (about 6,000 files) into their type check.
export interface PageWaitProgress { reason: string; startedAt: number; deadline: number; elapsedMs: number; percent?: number; endedReason?: string; reasonTemplate?: string; reasonTarget?: string }
