# Shell

The look of [Pi Roam](https://github.com/earendil-works/pi), in two halves: Maui's cool palette and controls, and
Framelift's window. Light is a near-white page with a teal accent; dark is a near-black page with a violet one. The
sidebar and the title bar are one frame around a content card, the open tab is a raised pill, and the composer's dock
has Maui's fade with the scroll-to-end button where the actions bar is.

Everything is on Elanor's semantic tokens or on the shell's own `--shell-*` ones, so Pi Roam's parts, Pi's own
plugins' and another plugin's follow the palette without knowing about it. Only fonts the system already has are used:
this plugin ships none (Maui's Commit Mono is left out; code is drawn in the system's monospace).

## Light and dark

Both follow **Settings → Appearance** and the system's own preference. The palette is ported from
[pi-roam-maui](https://github.com/tanishqkancharla/pi-roam-maui): the same greys, the same accent steps, the same
syntax colours for code, the same radius scale (4 / 6 / 8 px, and 6 / 8 / 12 under a finger) and the same quiet
surfaces — popups, menus, the search dialog, settings faces, dialogs.

| | Light | Dark |
| --- | --- | --- |
| Page | `#fcfcfc` | `#111` |
| Frame around the sidebar and title bar | `#f6f6f7` | `#191919` |
| Content card, elements | `#ffffff` | `#111` card, `#222` elements |
| Text | `#202020` / `#646464` | `#eee` / `#b4b4b4` |
| Accent | teal `#12a594` → `#008573` | violet `#6e56cf` → `#baa7ff` |
| What is open in the sidebar | a teal tint | a violet tint |

Control styling is Maui's: one weight, no lag between states (scoped to the controls people press — a spinner, a
progress bar, a popup opening and a plugin's own animation keep theirs), a raised surface for anything that opens over
the page, and one loud target (the primary action) in the accent.

## The window

Framelift's frame, in the palette above:

- The sidebar and the title bar are one frame; the content is a card inside it with a fine hairline, and the open tab
  is a raised pill. Corners ease into their sides (`corner-shape: superellipse(1.4)`) where the browser draws a
  squircle, and fall back to the same corner as a path elsewhere.
- A chat alone in its pane has no tab row, and no **+** beside it; with a second tab in that group both are back.
- The composer's footer stands level with the sidebar's foot.
- The sidebar's toggle is in the title bar, over the content's left edge, and travels with that edge as the sidebar is
  dragged wider or narrower.

### Apps beside the chat

The button at the top right opens the right panel of a chat: **Apps**, a list of what can open beside it (the bundle's
apps first, then every view Pi's **+** menu offers). A press opens the view where the list was. With views open it
hides them and the chat takes the room; a second press brings them back. **Pin** an app to keep its button in the title
bar.

A side entry a press opens (spacewrks.interrupt's background jobs, `opens: "open"`) is not in that list: it belongs
to the job it shows. For a view to be listed as an app, add `bundleApp: { order }` to the side entry it gives
`SessionParts`.

### Two areas into one

Drag the line between the chat and what stands beside it all the way to one side and the two become one area of tabs;
the side that is about to become tabs fades meanwhile. With more than two areas only the two on either side of that
line merge; the rest keep their place and width.

### Your sidebar

- **Order:** drag a chat among chats, a project among projects, a pinned chat among pinned ones. New chats still come
  first, new projects last. **Reset order** in a row's menu goes back to Pi's. The order is kept in this browser.
- **Move:** drop a chat on a project, or between a project's chats, to move it there; drop it among the chats above the
  projects to take it out. If the chat would lose something the project gives it, you are asked first.
- **Archive** on a chat's row, beside its ⋯.
- **Mark as unread** in a chat's menu, and **Mark as read** again. The marks are kept on your Pi, so your phone shows
  them too.
- Your initial at the sidebar's foot opens your settings; pointing at it says your name.

Pi's icons are redrawn as thin outlines by the shape Pi draws — one line weight at every size.

## The composer's dock

- Maui's fade above the composer is always drawn, and the composer stands above it so its own top border and shadow are
  never clipped. It rises over whatever actions bar the session has: Pi's subagents' summary, spacewrks.interrupt's
  background jobs, an elevated agent's row, a plugin's own chip (`data-shell-dock-action`, or Maui's
  `data-maui-dock-action`).
- **The scroll-to-end button** is copied to the right end of that bar while a reader has scrolled up: the subagents'
  summary where there is one, else spacewrks.interrupt's background jobs bar — so it stands after their chip rather
  than over it. With neither bar, Pi's own button stays where it is, aligned to the trailing edge of the composer above
  the fade. Pi's button itself never moves: the copy presses it.

## On a phone

- The browser's own bar (the address bar, an installed app's status bar) is painted in the shell's frame colour:
  `#f6f6f7` in light, `#191919` in dark, re-synced as Appearance or the system changes and when an installed app
  comes back from the background. iOS's status-bar style is named where the page has none.
- iOS Safari, installed, ignores the viewport's own keyboard resizing: the visual viewport's height and offset are
  mirrored on the root while its keyboard is up, so the title bar and the composer stay inside what is seen. Pinch-zoom
  is never touched.
- Safe areas are respected (the notch, the Dynamic Island, a landscape cutout, the home indicator), a chat's bubbles
  and the composer share one 16px gutter, and the field wraps with Attach and Send at its bottom right.
- In an installed app, a swipe from the screen's start edge opens the sidebar drawer instead of going back in the
  browser's history. Nothing is pushed on the history, and a vertical scroll, a horizontal scroller, a field, a text
  selection and a pinch-zoom are all left alone.

Interrupt's pieces stay usable at both widths: its mode picker beside Send (`[data-interrupt-mode]`) keeps its own
size, weight and room to be pressed, and its raised hand (`[data-interrupt]`) keeps Send's box.

## How it works

One web facet (`web.tsx`) and stylesheets, split by what they are:

| File | What |
| --- | --- |
| `theme.css` | the palette, the fonts, and the mapping onto Elanor's semantic tokens |
| `controls.css` | Maui's control rhythm, menus and tooltips |
| `surfaces.css` | popups, the search dialog, settings faces, dialogs |
| `frame.css` | the window: the frame, the card, the pill tabs, the sidebar's rows |
| `apps.module.css` | the launcher, the title bar's buttons, the account |
| `dock.module.css`, `details.module.css` | the dock's fade, its actions-bar chips, the scroll-to-end button |
| `mobile-pwa.module.css` | the phone: safe areas, the keyboard, the composer's gutter |

The stylesheets find Pi Roam's parts by their data attributes; a part a Pi update renames keeps its usual look. The
parts of ours are `bar.tsx` (the title bar), `launcher.tsx` (the Apps list), `area.tsx` (the session's area as the
bar reads it), `merge.ts` / `merge.tsx` (two areas into one), `order.ts` / `drag.tsx` / `move.tsx` (the
sidebar's order and moves), `unread.ts` / `unread.tsx` (Mark as unread), `archive.tsx`, `account.tsx`,
`icons.ts` / `icons.tsx` (the icons), `typing.tsx` (the first-letter fix), `dock-end.ts` (the scroll-to-end copy)
and `pwa.ts` (the phone's page). Each rule that only data can decide is a plain function with a unit test beside it.

The mark a chat left unread is kept by the Pi (`own.ts`, `server.ts`), so every device of yours shows it.

## Develop

Needs Node 26.15.1 or newer.

    npm install --ignore-scripts
    npm run format
    npm run check
    npm test

`npm run check` runs TypeScript, Biome and `pi-roam plugin check`; `npm test` runs the unit tests (node's own
runner).

## License

MIT, with [third-party notices](THIRD-PARTY-NOTICES.md): Maui (MIT), Framelift by Paradev (MIT) and Lucide's icons
(ISC).
