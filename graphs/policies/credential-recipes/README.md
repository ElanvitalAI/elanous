# User credential recipes

The credential runner loads only `<config>/recipes/credentials/<name>.yaml`.
This directory contains opt-in templates; shipping a template neither installs it
nor grants a desktop access to a credential.

The Tailscale template opens the personal Keys page, hands control to the person,
and captures an issued auth key into their vault. It does not select an account,
issue a key, enroll a device, or return a credential value to the agent.

To use it:

1. Review `tailscale.yaml` and copy it to the active user's config directory as
   `recipes/credentials/tailscale.yaml`.
2. In the desktop, verify the final HTTPS document URL and a selector matching
   exactly the issued key field. The shipped `input[readonly]` selector is a
   candidate, not a verified Tailscale DOM contract. Update the user recipe if
   needed; redirects, multiple matches, and missing fields must not be bypassed.
3. Provision an exact `credentials.handles` capture binding in the desktop's
   browser policy: `url` from the open step, `name` from the capture `secretRef`,
   `selector` from the capture step, and `operation: capture`. Bind `account` to
   the user's active desktop account where applicable. The shipped default
   handles list remains empty. This template does not add a grant-loading UI.
4. Run `desktop_browser_credential_recipe` with `{"name":"tailscale"}` in that
   user's config context. During handoff, select the intended account and create
   an untagged key with the intended lifetime and reuse settings; press Done only
   while the issued key is still visible in the granted document.
5. Check `ok: true` and the captured handle. Do not print, screenshot, or paste
   the key into logs or chat. On refusal, inspect the step/code, correct the
   document/grant, and retry with the person; do not broaden the selector.

Tailscale documents key creation and user/tag identity in
[Auth keys](https://tailscale.com/docs/features/access-control/auth-keys).

Evidence: the synthetic scene covers capture, cancellation, denied capture,
wrong-origin return, missing user installation, and absent handoff. Removing the
handoff from the shipped template makes the success scene fail. All six
proc-lifecycle edges are not applicable: this recipe adds no process lifecycle.
Live verification on 2026-12-21 was blocked by `desktop-not-running`; real
issuance and the candidate selector remain unverified. The board done criterion
must remain open until one user-approved live capture succeeds.
