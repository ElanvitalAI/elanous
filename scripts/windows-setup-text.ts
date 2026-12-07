// Bun bundles the Windows setup kit as text for the desktop launcher.
declare module '*/windows-setup.ps1' {
  const script: string;
  export default script;
}
