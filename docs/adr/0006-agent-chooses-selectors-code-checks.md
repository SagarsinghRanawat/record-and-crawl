# ADR 0006: The agent chooses how the List and Fields are found, and the code checks it

Status: accepted, 2026-12-31

The recorder writes selectors by fixed rules. Real pages broke them: ids generated anew for each visit, rows marked up in
different ways, a second table of the same shape. Each fix was one more rule for one kind of element.

The baseline from now on: finding what entries and visits have in common is the agent's work. The code follows the Workflow
JSON and gives the result by a deterministic path. It gets no rules for one website or one kind of element.

- **What the agent sees**: the markup of the marked entries, of a few others of the same List and of what is around them,
  read on two visits, each in a fresh session, that run the Workflow's own steps
  ([ADR 0004](0004-crawlee-runs-every-replay.md)). It arrives as
  quoted website data. The marked entries are recognised by the marked values, not by a selector that may be out of date.
- **What it may propose**: a Proposal holds one selector for the marked List and one for each marked Field, as standard CSS
  or XPath. What a Field reads (its text or an attribute) stays as it was marked.
- **One selector each**: it replaces all the automatic ones. With several candidates, the later ones would be saved without
  ever having been checked.
- **What the code checks**: it replays the Workflow with the proposed selectors, hidden, in a fresh session. They are saved
  only when the marked values come back; otherwise the Workflow stays as it was and the agent is told why.
- **Every entry counts**: values that repeat do not show that a selector fits, because the same wrong link comes back each
  time. So the check also counts the entries where a Field is empty, where it is read from another part of the entry than
  its marked value, and those outside the part of the page with the marked ones. Only a marked entry whose value is known says
  where a Field is read. "Part" is decided from the marked entries and the structure of each entry, never from a kind of
  element. The code cannot know whether the website is like that, so it asks: the agent confirms the exact findings for those selectors, and the person sees them, with their counts, before approving.
- **A refusal by the website is not the selectors' fault**: a website may refuse only hidden browsers, so the check is
  made once more in a visible window, and its refusal there is reported as such.
- **A Recording made with an agent needs an accepted Proposal**: without one for exactly this version, the person is not
  asked to approve. So the recorder leaves its rules for tables (a cell's column, the column headers) out of such a
  Recording. They stay for Recordings a person makes on the command line, which have no agent, and are not extended.
  Without the rules the recorder cannot always tell which value of the second marked entry belongs to a Field; it then
  saves none, and the check does not ask for it. On a page without classes every automatic selector goes by position, so
  they can agree on a wrong value for the second entry, and the right selectors are then refused. The agent sees both
  values, and marks the List again by two entries that are built alike, then the Fields.
- **Three failed proposals end it**: the count is kept with the Recording, and the agent is told to stop and tell the
  person. A Recording a person made is approved without a Proposal, but not while the last one failed and none was
  accepted: the automatic selectors never stand in silently.
- **Approval stays with the person** ([ADR 0005](0005-chat-agent-records-workflows.md)): an accepted Proposal makes a new version of the Workflow, which needs a new Watch
  replay. An approved Workflow takes no Proposal.

The agent may not give steps, addresses, values or code, because it reads the website's text while it chooses. A step nobody
did could click anything; a value could be made up; code could do either. A selector can only point at something on
the page, and the code sees whether it points at what was marked. Items come only from a Replay: no tool takes them.

## Considered Options

- **More rules in the recorder**: each one fits the page it was written for, and the next page needs another.
- **The agent writes a script that extracts the data**: finds more, but nobody can check what it does before it runs, and it
  would be a second way to run a Workflow.
- **Several selectors for each mark, tried in order**: looks safer, but hides that the first one stopped working.
