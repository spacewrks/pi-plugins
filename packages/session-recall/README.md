# Session recall

Lets a session's agent search and read the transcripts of other sessions it may already reach, through code mode.
**Experimental:** a Pi Roam update can stop search until this plugin is updated. See "Limits".

## Turn it on

Off until you add it: installing the plugin gives no agent anything. In the Settings of Global (every session) or of one
place (the sessions there), add **Session recall** with "New here". Its Settings has a switch per tool, and a place
below turns it off there with Disable here, which is worth doing for a session you share.

Updating from 0.1.0, which was on for every session: it stays on. Turn its switches off in Global's Settings if you
don't want that.

## The tools

```ts
await tools.spacewrks__session_recall__tools__search({ query: 'deploy "api key" conf*' });
// { hits: [{ session, name, conversation, entry, role, at, snippet }], named, searched, more }
await tools.spacewrks__session_recall__tools__read({ session, conversation, entry });
// { name, entries: [{ entry, role, author, text }], older, newer, truncated }
```

`read` names tool calls; `tools: true` adds their arguments and results. The main agent has the tools, subagents don't.

## Who may read what

Asked anew at every call, on the server (`reach.ts`). An agent reads another session when either holds:

- Pi's agent to agent broker lists it as one the agent may start with: same agent network and an open inbox, or the
  agent is Admin there.
- The agent has a role with Read there, a Private session too.

Never: archived sessions, and Private or replies-only ones without a role. Turning off the agent to agent `list` tool
at a place also ends the first way there.

Anyone who can message an agent with these tools can ask it what the sessions it reaches say, secrets included.

## How it works

- **Index:** Pi's own (`pi.search`, `server/search.sqlite`), opened read only. No second copy, no indexing of its own.
- **Read:** the session's own worker reads its transcript, started if it is down. No run starts there.

## Limits

- The index file is private to `pi.search`. This reads format 2 (Pi Roam 1.12.0) and refuses any other, so a Pi Roam
  update may stop `search` until `index-file.ts` is updated. `read` doesn't depend on it.
- Tool output isn't indexed: it can be read, not searched. Only messages Pi indexed are found.
- The whole reach is worked out per call: fine for tens of sessions, not measured for thousands.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
```
