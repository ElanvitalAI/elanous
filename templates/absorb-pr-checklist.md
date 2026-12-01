# Absorption PR — Legacy Trigger Retirement Checklist (OPS-HYGIENE-AFTER-ABSORB)

When a PR declares `absorbs:` or `replaces:` for an existing background script or loop, landing the code alone is **not** done. Attach an exit-code `0` retirement receipt for every retired legacy trigger before merge:

- [ ] **`launchd`** — unloaded/booted out and archived (`launchctl bootout ...`, `rc=0`, 0 active jobs remaining for absorbed IDs)
- [ ] **`cron`** — removed from host crontab (`crontab` diff / archive, `rc=0`, 0 active cron lines remaining for absorbed IDs)
- [ ] **`schedule`** — disabled or removed from `eln schedule` (`eln schedule disable|rm <id>`, `rc=0`, 0 enabled rows remaining for absorbed IDs)
- [ ] **False-red hygiene** — thresholds match `graphs/policies/ops-hygiene-after-absorb.yaml` (`op-cron-fire` 1 = `10/h`, stopped VMs are not counted as red, no `gh pr list` polling in hourly prompt)
