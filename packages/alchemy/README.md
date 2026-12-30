# Alchemy

Lets agents provision infrastructure with [Alchemy](https://alchemy.run), using master keys kept in one isolated
Infisical project.

**Status: early, not useful on its own yet.** You can connect Infisical and save master keys. It cannot plan or deploy
anything, and agents get no tools from it yet.

```sh
pi-roam plugin install npm:@spacewrks/alchemy
```

## Setup

1. In Infisical, use a project that holds only master keys (slug `alchemy-master-keys` by default). Keys live in its
   `prod` environment, at `/`.
2. Make a machine identity with Universal Auth and add it to that project only, with read and write access.
3. In Pi, open Global settings, Things, **Alchemy**, and connect with its client ID and client secret.
4. Add master keys there, named as Alchemy's providers read them, such as `BOAT_API_KEY`, `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID`.

Only Infisical's US cloud is supported.

## Who sees what

- Everyone with a role, and the agents, see whether it is connected and the names of the keys.
- Admins connect it and save keys. A saved key or sign-in is never shown again.
- The sign-in is encrypted in Pi's vault. The master keys stay in Infisical.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page   # needs Chrome or Chromium (CHROMIUM_BIN)
```
