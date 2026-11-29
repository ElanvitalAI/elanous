# ELS troubleshooting

- **`els` is not found:** open a new terminal after installation and check your PATH; see the [installation guide](/getting-started/install).
- **A remote host is down:** check the host's connectivity and whether its ELS server and configured read listener are running. `els ls` reports host reachability and reasons.
- **A widget is unavailable:** run `els widget ls` to see its readiness and description.
- **A shortcut does something different:** open `ctrl+b ?` in ELS; some shortcuts have different meanings in tile or popup contexts.
- **Terminal features fail:** run `elanous doctor`; see the [main troubleshooting guide](/help/troubleshooting).
