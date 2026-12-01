# Phase 3.1 infrastructure audit

Observed 2026-11-29 on Windows. FloCafe3 3.14.1, branch `master`, commit
`ad05d91c72b5159d70b45d5723c868b0dfb452ca`. These observations describe the host at the
time of inspection.

| Check | Observation |
| --- | --- |
| Docker installation | Docker CLI 29.9.2 and Docker Desktop executable present. |
| Docker context | `desktop-linux` active. The local `default` context also exists. No `DOCKER_HOST` or `DOCKER_CONTEXT` override was observed. |
| Docker Engine | `docker info` could not find the expected Linux engine named pipe. Docker Desktop and its backend were not observed in the process-name snapshot. `com.docker.service` was stopped. |
| Docker diagnosis | Installed but the configured local engine is not running or exposed. The observed endpoint error was missing pipe. An incorrect context, daemon permission denial or a virtualization failure was not established. |
| WSL | WSL 2.6.3.0. Ubuntu and docker-desktop are registered at version 2 and were stopped. Distribution enumeration was denied in the restricted shell and succeeded in the approved read-only host query. |
| Windows | Windows 11 Home Single Language, version 10.0.26300, build 26300. |
| Virtualization | Windows reports a present hypervisor. Processor flags for firmware virtualization and SLAT both returned false. Those flags and the presence of WSL2 registrations do not establish capacity to run a dedicated Windows guest. No VM or WSL distribution was started. |
| Host resources | 15.7 GiB RAM, 2.4 GiB free at inspection, and 40.0 GiB free on C:. |
| POS process and socket snapshot | No matching FloCafe, Electron or Node process appeared in the filtered snapshot. No TCP entry matched standard POS ports 3001–3003, original E2E ports 31101–31103, or proposed QA ports 31641–31643. This does not reserve ports or inventory other hosts. |
| Existing safety controls | The Phase 3 preflight rejects unsafe path inputs and fails at containment. No application launcher is enabled by this phase. |

No software was installed and no service, Windows feature, Docker context or runtime config
was modified. No application database or credential store was opened. Inspection used process
names and port numbers only for live-process discovery.
