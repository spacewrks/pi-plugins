# Alchemy

Lets agents provision, inspect and destroy infrastructure with [Alchemy](https://alchemy.run), using master keys and app
service keys kept in one isolated Infisical project. Nobody pastes keys, and no agent ever sees a key value.

```sh
pi-roam plugin install npm:@spacewrks/alchemy
```

## Setup

1. In Infisical, use a project that holds only Alchemy's keys (slug `alchemy-master-keys` by default). Master
   provisioning keys live in its `prod` environment at `/`; app service keys live at `/services`.
2. Make a machine identity with Universal Auth and add it to that project only, with read and write access.
3. In Pi, open Global settings, Things, **Alchemy**, and connect with its client ID and client secret.
4. Add **master keys** named as Alchemy's providers read them (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
   `BOAT_API_KEY`, etc.).
5. Optionally add **service keys for apps** (such as `OPENAI_API_KEY`) under `/services`. Stacks read them with
   `Config.Redacted("NAME")` in Construction and bind them onto Workers.

Only Infisical's US cloud is supported.

## What it does

- **Isolated runner**: runs a project folder's own `node_modules/.bin/alchemy` (`plan`, `deploy`, `destroy`) for a
  stage with a clean environment, an isolated temporary `HOME` deleted on exit, one active run at a time per stack and
  stage, and detached execution that survives plugin reloads and Pi restarts. Every known key value is scrubbed from
  output before anything is stored or shown.
- **Agent tools** (`spacewrks__alchemy__connection`): `services` (key names only, plus a complete starter example),
  `plan`, `deploy`, `destroy`, and `stacks` (deployed resources and public outputs with secrets masked as
  `"<redacted>"`).
- **Run history**: records who ran what, when, what changed, whether it succeeded, and the cleaned log on the Alchemy
  page.
- **Protected stacks**: ordinary stacks are created, updated and destroyed with no approval. When a person marks a
  stack as protected, destroying it or any deploy that would delete or replace a resource waits for an Editor's
  approval. Only a person can remove protection.
- **Secrets for other plugins**: exposes the server-only local contract `StackSecrets` (`@spacewrks/alchemy/contract`),
  letting another plugin's server code read a single secret output of a deployed stack (`readSecretOutput`).

## Who sees what

- Everyone with Viewer or above, and agents, see connection status, key names, deployed stacks (with secret outputs
  masked), and cleaned run history.
- Agents and Editors can run `plan`, `deploy` and `destroy`.
- People with Editor or above can protect and unprotect stacks and approve destructive changes on protected stacks.
- Admins connect Infisical and save master and service keys. A saved key or sign-in is never shown again.
- The Infisical sign-in is encrypted in Pi's vault; keys stay in Infisical.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page   # needs Chrome or Chromium (CHROMIUM_BIN)
```
