# Interrupt

A message you send while Pi works waits until its current step has ended. This plugin has Pi read it now. The script or
command that runs goes on in the background, where you can see it and stop it.

## How a message is sent while Pi works

A picker beside Send says what Enter does while Pi works. It is yours, in all your sessions:

- **Interrupt** (the default): Pi reads the message now.
- **Steer**: Pi reads it after its current step, as without the plugin. While it waits, a lightning bolt beside Send
  interrupts for it.
- **Queue**: Pi reads it when its run has ended.

Two keys do the same in every mode:

- **Alt+Shift+Enter** (⌥⇧↵) sends what you have written as an interrupt. With nothing written, it interrupts for the
  message that waits. Change the key in the keys editor ("Send as an interrupt").
- **Alt+Enter** (⌥↵) is Pi's own and queues the message.

## What an interrupt does

- **While a script or a shell command runs**, nothing is stopped. It goes on in the background, Pi reads your message at
  once, and the result comes to Pi as a message when it ends, also when Pi is idle by then.
- **While another tool runs** (reading or editing a file), it is waited for: these are quick.
- **While Pi writes a reply**, there is nothing to go on: the reply is cut off and Pi starts again with your message.
  Messages queued until the run ends are read then too.

## What is in the background

- **Above the composer**, a chip counts the scripts and commands that run. Press it for the list, with Stop on each.
- **In the transcript**, a line stays where each was started: its name, what it is at, its time, and in the end
  Finished, Failed or Stopped. Pi's own line above it ("Ran a script", "Ran a command") is over from the interrupt on.
- **In a panel**, opened from either: a script's steps with the output of each, or a command's output, live; Stop; and
  the script or command itself.
- You can also ask Pi how it is going, or to stop it: it has the tools `spacewrks__interrupt__list` and
  `spacewrks__interrupt__stop`.

Good to know:

- **Pi's own Stop button does not reach it.** That ends Pi's run. Use Stop in the list or the panel.
- When you stop something, Pi is told, but doesn't start working because of it.
- It can change files while Pi works on the same ones.
- After a restart of Pi a script goes on where it was. A shell command does not: Pi reports it as interrupted.

## Rules

- Whoever may Stop the session's agent may interrupt it.
- Only a session's main conversation has it. In a subagent's tab the picker isn't there and a message is a steer: the
  main agent waits for the subagent's run to answer.
- In chat mode the key sends to the people, as Enter does, and interrupts nothing.

## How it works

Pi can't take a running call out of the run that waits for it. So in the main conversation every script and shell command
runs from its start in a background task, and the call the model made waits for that task (`background.ts`). An interrupt
ends the wait (`interrupt.ts`). A call nobody interrupts answers as it would without the plugin. Tool hooks of other
plugins see such a call twice: the waiting one, and the one that runs.
