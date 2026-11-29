# Remote hosts & seats

`els ls` lists local panes and registered hosts. A host that does not answer is reported as down. `els read` can read a local pane or a registered `host:workspace/tab/pane` address:

```bash
els ls
els read host:workspace/tab/pane
```

Hosts are configured in `els/hosts.json`. The HTTP listener accepts loopback or tailnet addresses, not public interfaces. Reading on the tailnet is not an authentication boundary: anyone with access to the listener can read it. Remote input has separate allow-list and audit controls.

`els seat` opens a seat tab. `els status-board` displays seat state and reason. `els attach` can attach to a local pane or a registered remote pane; `ctrl+b q` detaches without closing it. Availability and access depend on the remote host and its configuration.
