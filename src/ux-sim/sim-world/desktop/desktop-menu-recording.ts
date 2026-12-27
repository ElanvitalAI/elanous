// Recorded labelled menu paths for the daily regression simulation.
const common = [
  'Elanous > {atelier.display}', 'Elanous > Settings › Browser › My details…',
  'Elanous > Settings › Connections & codes…', 'Elanous > Check for Updates…',
  'File > Open Folder as Project…', 'File > Link Folder to Design…', 'File > Connect AI Subscription…',
  'File > Sign in to Elanous…', 'File > Account', 'File > Vault', 'Browser > Keyboard Shortcuts',
  'View > Show or Hide Files', 'View > Show or Hide Work', 'View > Split or Tab the Right Panel',
  'View > Close the Right Panel', 'View > Switch Chat or Terminal mode', 'View > Show or Hide the Left Side',
  'View > Show or Hide the Right Side',
];
export function recordedMenu(os: string): string[] {
  return os === 'win32' ? [...common, 'File > Development environment',
    'File > Development environment > Add Rust development environment…',
    'File > Development environment > Linux side (WSL)…'] : [...common];
}
