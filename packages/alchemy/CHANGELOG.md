## [0.2.1]

### Changed

- Redesigned the Alchemy Settings page: plain-English overview, compact Infisical status row, cloud keys grouped by
  provider with one-click presets for 20 providers (plus custom keys), modal forms for adding/updating keys and app
  secrets, and scannable deployed stacks and run history rows.

## [0.2.0]

### Added

- Isolated Alchemy runner (`plan`, `deploy`, `destroy`) with clean environment, per-stack+stage concurrency locking,
  streaming secret redaction, and detached execution with automatic recovery across plugin reloads and Pi restarts.
- Agent tools (`services`, `plan`, `deploy`, `destroy`, `stacks`) with a self-contained starter example.
- Run history (who, when, what changed, status, and expandable cleaned log) and deployed stacks view on the Alchemy
  page.
- Protected stacks: people can mark and unmark stacks as protected; destroying a protected stack or deleting/replacing
  its resources requires a person's single-use approval.
- App service keys stored under `/services` in Infisical, managed from Settings and injected for `Config.Redacted`.
- Server-only `StackSecrets` local contract for other plugins to read one secret output of a deployed stack.

## [0.1.0]

### Added

- The Infisical connection and its Settings: sign in with a machine identity, see and save master keys.
