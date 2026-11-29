# Remote hosts and seats

`els ls` lists this host and configured hosts; a host that does not answer is shown as down. `els read <pane>` accepts a local pane ID, `ws/tab/pane`, or `host:ws/tab/pane` on a registered host. `els attach <pane>` can attach to a local or registered remote pane. Remote access requires the host to be configured and reachable; it is not automatic cloud provisioning.

`els seat <seat>` opens a seat tab; `els seat set OP` registers the OP seat as the server owner's explicit action. Check `els seat --help` and `els status <pane>` for current behavior. `els do <pane> <text>` submits a line through the control door: local control is default-deny, and permissions or confirmations may apply. Reading a pane does not grant permission to control it.
