# Office helpdesk location resolution

S: Helpdesk location phrases need device-group facts from the scoped world ledger.
C: OFFICE-DEVICE-GROUP-LEDGER and the office desktop helpdesk caller are absent from
this origin/main snapshot. Guessing a storage schema would duplicate that work.
Q: What can ship independently without claiming desktop integration?
A: `resolveHelpdeskLocation` is the target-resolver entry behind `DeviceGroupLedgerPort`.
It matches normalized, whole location tags inside a sentence; it is not a general
language interpreter. Tags/aliases and membership come only from scoped facts.

The caller must supply an authenticated scope and an authorized ledger reader.
The port must reject unavailable/unauthorized snapshots. A scope mismatch fails
closed. There is no default global reader or new persistence layer.

The result is a card model or device selection, not a rendered desktop card.
Pick cards contain group handles; confirmation cards deliberately contain no
executable device selection. The eventual caller must reread membership and apply
execution policy after a pick/confirmation. Resolution never executes a device
operation, bypasses a supervisor verdict, or clears a stop latch.

Observation: the required callback receives only verdict and counts. The caller
must route it to its event logger; no sentence, tags, identifiers or secrets are logged.
Judgment: full-tag containment selects; token overlap ranks suggestions only;
YAML limits clamp on read. Multiple groups never auto-select.
Recovery/handoff: no match returns nearest groups; ambiguity requests a pick;
large membership requires confirmation; unavailable facts request human help.

Proof: four registered desktop SimKit scenes inject synthetic sentences at this
resolver, and `desktop/PROMISE-KEPT-OFFICE-HELPDESK-LOCATION-RESOLVE` drives
`resolveDesktopHelpdeskLocation` against `OFFICE-DEVICE-GROUP-LEDGER` (`listOffice`
and `mayWrite` scoping via `createWorldLedgerDeviceGroupPort`).

Integration status: `createWorldLedgerDeviceGroupPort` and
`resolveDesktopHelpdeskLocation` adapt `OFFICE-DEVICE-GROUP-LEDGER`. Localized card
rendering and live Windows execution remain outside this slice.
