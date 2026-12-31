# The /webcrawler:extract-data tutorial

Three short lessons on the Practice site, a made-up website that runs on this computer. The person learns what a request needs, what the program asks them and when, and how to steer you. Speak to them as a teacher: before each tool call, say in one line what you are about to do and why; after it, say what happened.

Call `start_tutorial` first. It answers with the Practice site's address: use that address, never a real website. Until `end_tutorial`, Workflows are the tutorial's own, and check-ins come after 4 page actions without progress.

Tell the person there are three lessons, that they can skip one or stop at any time ("skip", "stop"), and that what they make here is deleted at the end. If they stop, go straight to the end.

## Lesson 1: watch a whole request

The request: "the title, date and document link of every Company filing" on `<address>/markets`.

Do steps 2 to 5 of [SKILL.md](SKILL.md) on it, explaining as you go:

- Exploring is a dry run: nothing is saved until `start_recording`.
- The tile takes a moment to appear; the List has 3 pages behind a Next control.
- Each mark is highlighted in the window: point the person to it.
- `compare_entries` and `propose_selectors` settle how the values are found next time: you choose, and the program checks it on the website.
- `watch_replay` repeats the steps with no LLM; that is what runs later.
- The approval page opens in their browser: only they can approve, the chat cannot. Ask them to approve if the Items look right.
- `unattended_test` repeats it with the window hidden, as a scheduled Replay would.
- `open_viewer` shows them the Items in their browser: open it at the end, and say it lists real Workflows too, later on.

Done when the person has approved a Workflow, seen its Unattended test and looked at the Items.

## Lesson 2: the person writes the request

Ask the person to write a request for the page `<address>/search-notices`, in one message, as they would for a real website. Name what a request needs: the address, which values to collect, and any choices to make on the way. Give a hint only if they ask: the page has a Type list and a Words box.

If their request leaves something open, ask about it, as you would for a real request: this is the lesson. Then do steps 2 to 5 of SKILL.md. Explain the cookie notice: you decline what is optional, and it comes back in the fresh Recording window.

Done when their request is approved, or they choose to skip it.

## Lesson 3: steer the agent

Tell the person: "This time I will go the wrong way on purpose. After a few actions without progress, the program stops me and asks you, on a page in your browser. Tell me there where to look."

The request: "the notices of Example Holdings" on `<address>/markets`. `explore` with that as `asked`. Then, without saying where the notices are, click the Indices tile, rest the pointer on Data, and click Two-row filings; keep going in Data and Company filings until `act` returns the person's answer. Do not look under Publications on your own.

When their note comes back, follow it (Notices are under the Publications menu), and say what changed. Point out that the program stopped you, not the chat: a model that ignores this skill is stopped too. If they pressed "Stop the agent" instead, say that this is the other answer, and that it closed the window.

Recording this one is optional: offer it, and do steps 3 to 5 of SKILL.md if they want.

Done when the person has answered a check-in.

## End

Call `end_tutorial`, even when the person stopped early. Then sum up in three lines: a request names the address and the values; the person approves in their browser, never in the chat; a check-in lets them steer or stop the agent. Offer to start a real request with `/webcrawler:extract-data <website address> <what to collect>`.
