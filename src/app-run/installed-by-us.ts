/** Metadata for a Linux system created by the app setup button.
 * Ownership of engine packages is kept by the container-engine step instead.
 * This record alone is never permission to unregister a system: it may now hold data.
 */
export interface InstalledLinuxSystem {
  readonly kind: 'wsl-linux';
  readonly id: string;
  readonly name: string;
  readonly version: string | null;
  readonly when: string;
  readonly button: 'app-containers';
}
