// Recorded labelled menu paths for the daily regression simulation.
const common = [
  'Elanous > {atelier.display}', 'Elanous > Atelier · Film', 'Elanous > Studio Samples…',
  'Elanous > Settings › Browser › My details…',
  'Elanous > Settings › Connections & codes…', 'Elanous > Connect a Phone…', 'Elanous > Check for Updates…',
  'File > Open Folder as Project…', 'File > Link Folder to Design…', 'File > Save a Thought…', 'File > Connect AI Subscription…',
  'File > Sign in to Elanous…', 'File > Account', 'File > Vault', 'Browser > Keyboard Shortcuts',
  'Help > Skydive Permissions…',
  'View > Show or Hide Files', 'View > Show or Hide Work', 'View > Split or Tab the Right Panel',
  'View > Close the Right Panel', 'View > Switch Chat or Terminal mode', 'View > Switch Simple or Full View',
  'View > Fold or Open the Left Menu', 'View > Show or Hide the Right Side',
  'View > Capture App', 'View > Capture Part of App', 'View > Look at This', 'View > Pick a Colour from the Screen',
];
export function recordedMenu(os: string): string[] {
  return os === 'win32' ? [...common, 'File > Development environment',
    'File > Development environment > Add Rust development environment…',
    'File > Development environment > Linux side (WSL)…'] : [...common];
}
