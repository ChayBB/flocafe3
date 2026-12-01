# Docker QA isolation design

The local Docker Engine is available (29.9.2). The resolved Compose configuration passes the static
review in `qa/scripts/compose-review.cjs`; its 20 synthetic unsafe mutations are rejected.
This proves the reviewed configuration matches the inert proposal, not runtime containment.
This is a proposed configuration.
Disposable Redis infrastructure probes passed nine checks and were removed afterward.
They verified private peer communication, blocking of a healthy synthetic peer on a separate
network, no IPv4 default route, a read-only root filesystem and restricted container settings.
The cached image used bounded tmpfs at `/data`; no image was downloaded.
The actual FloCafe application and mock printer now run using
`qa/config/docker-compose.runtime.yml`; their health, database and smoke checks pass.
See `QA_RUNTIME_RESULTS.json` and `QA_RUNTIME_SMOKE_RESULTS.json`. The disposable Redis
probes remain infrastructure evidence only, recorded in `QA_DOCKER_PROBE_RESULTS.json`.
The runtime uses no published ports because host publication did not work with the engine's
internal network. Use checks inside the container; the contained browser runner now passes
the first five authentication cases. See `QA_AUTH_BATCH_SUMMARY.md`.

## Project boundary

- Use Compose project `flocafe3-qa`. Build from a reviewed source snapshot and the locked
  dependencies. Copy only required source, compiled assets and synthetic fixtures into the image.
  Keep worktree database files, environment files and customer artifacts out of the build context.
- Run POS API, Server App and KDS in a dedicated QA service using the existing standalone harness
  and the approved QA startup adapter. Plan dedicated Compose-managed volumes for SQLite and logs
  at known QA-only destinations. Run as an unprivileged user with no host data or config mounts.
- Give application, browser runner and mock services one project-scoped internal network with no
  external network or default outbound route. Deny external DNS and HTTP with an enforceable
  network policy or verify equivalent isolation. Use service names only for approved peers.
- Publish only ports needed for host-side review and bind those ports to `127.0.0.1`. Proposed
  host ports in the inert proposal are 31641, 31642 and 31643. The actual runtime publishes none.
  If host publication requires additional network attachment,
  prefer a runner inside the internal network until containment is verified.
- Use no privileged mode, Docker socket mounts, host network mode, added privileges or host
  device passthrough. Drop Linux capabilities except any explicitly justified by a test need.
- Use mock ESC/POS capture and synthetic tender records. Disable notification delivery and
  production Connector polling. Use only a local mock or isolated fixture for Connector-specific
  cases. No production URL, printer route, payment account or credentials enter the containers.

## Required evidence before workload startup

Run `node qa/scripts/compose-review.test.cjs` and `node qa/scripts/compose-review.cjs`
to resolve the configuration with the explicit empty environment file and validate the
project, service options, image, inert commands, network, mounts, ports and environment.
These commands do not contact the engine or start containers. A passing result does not
open the workload gate; the actual container and network probes below are still required.

1. Check engine readiness and reserve the expected QA ports. Render the Compose configuration
   with explicit project and environment files and review it before creating containers.
2. Validate the rendered service definitions, mounts, volumes, port bindings, network
   attachments, privilege flags, devices, credentials sources and launch arguments against the
   rules above. Fail closed if interpolation adds an unapproved value.
3. After separate approval to create the infrastructure, use inert probes to verify the
   actual network and container settings by inspection. Check output from a private test
   endpoint and a synthetic disallowed destination. Do not probe a production destination.
4. Require verified database-path confinement, no external egress, and mock-only side effects
   before starting FloCafe or running a case. Collect the effective config, inspect results,
   probe outcomes, process ownership and database-path evidence.

The compatibility matrix assigns 189 cases to this lane. That is a placement decision.
Each case still requires its mapped automation or a verified manual procedure.
