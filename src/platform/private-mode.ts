// WIN-NATIVE-FALLBACK (12-14 elangram): `eln nexus run` on Windows died at boot with «member event directory must be a private
// directory» — fs.stat on Windows reports 0o666/0o777 permission bits whatever the folder's ACL says, so a POSIX
// «no group/other bits» check refuses every folder there. On Windows the user profile's ACL is what keeps ~/.elanous private.

export function usesPosixModes(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

/** True when a file or folder that must be private to its owner has group/other permission bits (never on Windows). */
export function openToOthers(mode: number, platform: NodeJS.Platform = process.platform): boolean {
  return usesPosixModes(platform) && (mode & 0o077) !== 0;
}
