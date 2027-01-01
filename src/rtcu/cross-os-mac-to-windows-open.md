# Mac-to-Windows handoff: remaining work

- Verify and ship the Mac-first handoff through the Windows guest: digest gate, unchanged Mac source, snapshot rollback, PC wake failure, empty-file safety and a Mac-to-Windows direction card. The referenced `desktop/WINMAC-MAC-TO-WINDOWS` scene is absent on this main revision, so its claimed synthetic coverage could not be checked here.
- Complete and measure a real hardware run. Hardware completion is open and unmeasured; synthetic coverage is not hardware validation.

The existing Windows-to-Mac synthetic transport coverage is separate; it does not establish Mac-to-Windows behavior. The Parallels guest transport now writes empty files without reading an empty base64 part, verified with a synthetic guest and snapshot rollback; this is only a transport building block, not a Mac-to-Windows handoff. See `cross-os-live.md`.
