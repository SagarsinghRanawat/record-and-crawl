# ADR 0005: A chat agent makes Workflows through the recorder, and only the person approves them

Status: accepted, 2026-12-14

A person can ask a chat app (Claude Code, Codex) for data from a website. The chat app's own model works out the route;
this project ships no LLM and no API key. A local MCP server (`packages/mcp`) gives that model the recorder:

- The agent acts with real clicks, hovers and typing in a visible window, and the recorder saves them as it saves a
  person's. The agent never writes steps, so every step in the Workflow was done once on the website. It may choose only how the
  marked List and Fields are found, and the code checks that ([ADR 0006](0006-agent-chooses-selectors-code-checks.md)).
- It explores first, unrecorded, then repeats only the needed steps in a fresh window.
- Marks go from the MCP server to the recorder, which runs in a Chrome isolated world. Nothing in the page can make one.
- The program enforces the limits, not the skill text: one website unless the person allows another, no typing into
  password or payment fields, 60 actions, one repeated Recording.
- Text from a website reaches the model as quoted data and never becomes an instruction or part of the Workflow's steps.
- Approval is a button on a local page that the program opens in the person's own browser. The model is never told its
  address and has no tool that passes an approval on. Approval belongs to one exact version of the Workflow (its
  SHA-256); a changed Workflow must be watched and approved again before it runs unattended.
- The Watch replay loads the website in a fresh session. A selector that finds nothing there, while another of the same
  step finds the marked rows, is dropped before the person is asked. An approved Workflow is never changed this way.
  The person is asked only when the agent's Proposal for exactly this version was accepted, and that Replay gave the marked
  values too: two Replays in fresh sessions that agree. Workflows approved before this rule keep running.
- A Check-in: after 15 page actions with no progress (a Recording started, a mark made, a Recording finished), the
  program asks the person on the same kind of local page before the next action. They stop the agent, or let it go on
  with a note, which reaches the model marked as the person's own words. A model that ignores the skill is paused all
  the same, and a website cannot answer for the person.

Automated tests use the Practice site only. A test on a real website is done by a person, on a site they choose.

## Considered Options

- **The model writes the Workflow's steps**: shorter to build, but a step could be in it that nobody ever saw work. Selectors
  for the marked List and Fields are the one exception (ADR 0006), because a Replay shows whether they find what was marked.
- **The model reports the person's approval**: text on a website could talk it into reporting one.
- **The model visits the website for every request**: costs tokens each time and can give a different answer each time.

## What this does not protect against

An agent that can also run commands on the computer can change the files of this checkout, the saved approval included.
The chat app's own permission prompts guard that.
