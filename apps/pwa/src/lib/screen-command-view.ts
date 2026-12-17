/**
 * The view the desktop main sends with the `elanous-screen-command` event
 * (apps/desktop/src/health-doctor.ts `PermissionView`).
 *
 * Declared here, not imported: the static build stages only apps/desktop/src/design,
 * so a type import from health-doctor.ts fails the PWA type check
 * (PWA-BUILD-PERMISSIONVIEW-IMPORT). src/ux-sim/sim-world/desktop/rtcu-native-permissions-mac.ts
 * asserts both shapes stay assignable to each other.
 */
export type ScreenPermission = 'screen' | 'accessibility' | 'microphone';
export type ScreenPermissionStatus =
  'requested-ungranted' | 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown';
type Labels = Record<ScreenPermission, [string, string]> & Record<ScreenPermissionStatus | 'title' | 'trial' |
  'review' | 'close' | 'privacy' | 'reset' | 'guide' | 'open' | 'ask' | 'failed', string>;

export interface ScreenCommandView {
  messages: Record<'ko' | 'en', Labels>;
  items: ScreenPermission[];
  failed: ScreenPermission[];
  enabled: boolean;
  adHoc: boolean;
  card: ScreenPermission[];
  rows: (Record<ScreenPermission, ScreenPermissionStatus> & {
    input: ScreenPermissionStatus;
    'permission-reset-after-update'?: ScreenPermission[];
  }) | null;
}
