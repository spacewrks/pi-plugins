# Transcript

The transcript, made easier to read: the files a message carries seen where they were said, a tray for the files you
attached, the thought of a run while it thinks, consecutive runs as one line, agents with marks of their own, and a
working mark that moves. Nothing here changes what Pi does: every part is this plugin's own sheet and its own words.

## What it does

- **Files in a message, seen.** An uploaded picture shows as a thumbnail above the words that carried it; a movie shows
  its first frame and opens a player. The bytes are asked of `pi.files` for that path only, from your own sign-in, and a
  mention is never resolved from prose. The mention itself stays: it still opens the file, and it says `@upload 2`.
- **An attachment tray.** The files in your composer show as thumbnails above the field, with a button to remove one.
  `@upload 2` names the second of them in the message (the `@` list completes it), so a message refers to a file without
  uploading its bytes twice.
- **The thought while it thinks.** A run's thinking shows its newest block's heading and its words, in the line Pi gives
  it, following the newest words until you scroll up.
- **Runs as one line.** Consecutive runs of work fold into "3 runs · 12 steps", with a pill per run that opens that
  run's steps. Only Pi's own activity lines are folded.
- **A working mark that moves.** Pi's working mark plays a bounded game of Life in the comet's three lights, still when
  the page is hidden or you asked for less motion.
- **Agents with marks.** Every agent the page names — its card, its row in the agents list, its tab, the message it sent
  — carries the same folded-paper mark, made from its name alone.
- **A subagent's message, folded.** It reads as one line ("Message from reviewer") until you press it; the sender
  button, the body, Show more and Copy are all still there.
- **Small things.** A quiet word when ⌘L copied the session's link; a link's address and a copy button on hover; and a
  repair for the jump a fast fling can make when history loads above you.

## Beside other plugins

- **`spacewrks.interrupt`** is unaffected. Its send-mode picker and interrupt button share the composer's `controls`
  slot with this plugin's tray, which adds nothing to that row (its thumbnails are portalled into the composer's field).
  Its job lines in the transcript are entries of their own, so folding runs never touches them, hides them or moves them;
  the working mark it draws inside a chip keeps its size and its place.
- **`spacewrks.shell`, `tk.maui` or no theme at all.** Every rule reads Pi's own `--semantic-*` tokens, and the
  sizes and colors it has of its own sit under `--sw-transcript-*`; every attribute is prefixed `data-sw-`. Nothing of a
  theme's is named, and nothing here collides with one.

## Rules

- Nothing outlives the page: every observer, listener, timer, portal and attribute is undone when it goes.
- A movie's preview is a same-origin address of `pi.files`' own download route, read in ranges by the player; a
  picture's bytes are bounded (8 MiB) and must say they are a picture before any of them is decoded.

## Install

```sh
pi-roam plugin install npm:@spacewrks/transcript
```
