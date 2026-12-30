## [0.4.1]

### Changed

- The send mode menu is compact: an icon and a name for each mode, without the explanations.
- An interrupt's icon is a raised hand.

## [0.4.0]

### Changed

- The plugin is now `spacewrks.interrupt` (it was `pete.interrupt`), and its tools `spacewrks__interrupt__list` and
  `spacewrks__interrupt__stop`. Remove the old plugin before you add this one, with nothing running in the background.
  Each person's send mode starts again at Interrupt, and marks the old plugin left in transcripts may not be drawn.

## [0.3.0]

### Added

- A picker beside Send for what Enter does while Pi works: Queue, Steer or Interrupt. Each person has their own.
- What runs in the background shows above the composer (a chip with a list) and in the transcript where it was started.
  Both open a panel with a script's steps and the output.
- Stop, in the list and in the panel.

### Changed

- Enter now sends as an interrupt by default. Pick Steer for the way it was.
- The contract `Interrupts` is version 2.

## [0.2.0]

### Changed

- An interrupt no longer stops the script or shell command that runs: it goes on in the background, and its result
  comes as a message.

### Added

- Tools for the agent to list and stop what is in the background.

## [0.1.0]

### Added

- First version.
