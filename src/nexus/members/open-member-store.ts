// Public-build stand-in for src/nexus/members/open-member-store.ts (release/public-export.yaml `replace:`). This copy never has a member database.
import { createMemberStore, type MemberServerStore } from './member-store.js';

export const memberDatabaseIsSet = (_env?: Record<string, string | undefined>): boolean => false;
export const memberBackupSeenFile = (memberDir: string): string => `${memberDir}/database-backup-seen`;
export const openMemberServerStore = (_env?: Record<string, string | undefined>): MemberServerStore => createMemberStore();
