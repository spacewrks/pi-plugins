# Spacewrks plugins for Pi Roam

One repository, one npm package per plugin: install only the ones you want.

| Plugin | What it does | Install |
|---|---|---|
| [Session recall](packages/session-recall) (experimental) | Lets a session's agent search and read your other sessions, once you add it in Settings | `pi-roam plugin install npm:@spacewrks/session-recall` |
| [Interrupt](packages/interrupt) | Has Pi read your message now, while its script or command goes on in the background | Not on npm yet |
| [Shell](packages/shell) | Cool light and dark theme (system fonts), framed workspace chrome, Apps panel, sidebar drag/unread, and mobile PWA polish | Not on npm yet |
| [Transcript](packages/transcript) | Inline image/video previews, attachment tray, live thought preview, grouped runs, working indicator, and subagent marks | Not on npm yet |
| [Alchemy](packages/alchemy) | Lets agents provision, inspect and destroy infrastructure with Alchemy | `pi-roam plugin install npm:@spacewrks/alchemy` |

A plugin's server code runs with access to all of your Pi's data. Read a plugin's README before you install it.

## Develop

Needs Node 26.15.1 or newer.

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```

Each plugin is a folder in `packages/`. To run them all from a checkout: `pi-roam plugin install <full path of the checkout>`.

## Release

1. Set the same new version in the plugin's `package.json` and `plugin.json`, and add it to its `CHANGELOG.md`.
2. Run `npm install --ignore-scripts` and commit, `package-lock.json` included.
3. Push a tag named `<folder>@<version>`, such as `session-recall@0.1.1`. GitHub Actions tests and publishes it.

A package's first version is published by hand (`npm publish -w packages/<folder>`). Then add this repository and
`release.yml` as its trusted publisher in the package's settings on npm; no npm token is stored on GitHub.

## License

MIT
