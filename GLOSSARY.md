# Webcrawler

A person shows the crawler once how to reach the data they want on a website; the crawler then repeats it by itself, on demand or on a schedule.

## Language

**Workflow**:
The steps a person takes on a website to reach the data they want, saved so they can be replayed and scheduled.
_Avoid_: script, flow, user journey

**Recording**:
One capture of a person, or an agent acting for them, showing a **Workflow** once in the browser, from which the **Workflow** is made.
_Avoid_: bundle, session

**Recording folder**:
The folder on disk that holds one **Recording**, the **Workflow** made from it, and the results of its **Replays**.
_Avoid_: bundle dir, recording dir, output folder

**Replay**:
One execution of a **Workflow** without the person, by hand or on a schedule, that produces **Items**.
_Avoid_: run, execution

**Unattended test**:
A one-time test of a **Workflow** in a hidden browser, as a schedule would run it, to confirm it works without the person.
_Avoid_: check, trial replay, validation, test run

**Item**:
One entry of the data a **Replay** collects, such as a single filing or announcement.
_Avoid_: record, row, result

**Field**:
One named value on an **Item**, such as its title, date or company name, named with a key the person chooses.
_Avoid_: column, attribute, property

**List**:
The part of a page where **Items** repeat in the same shape, whether as table rows, cards or tiles.
_Avoid_: table, results, grid

**Next-page control**:
The button or link on a website that shows the next part of the **Items**; a **Workflow** may have none.
_Avoid_: pager, pagination button

**Watch replay**:
A **Replay** started by hand in a browser the person can see, needed for websites that refuse hidden browsers.
_Avoid_: headed run, visible run

**Proposal**:
The selectors an agent chose for the marked **List** and **Fields**, one each. They are kept in the **Workflow** only when a **Replay** with them gives the marked values.
_Avoid_: suggestion, patch, fix

**Approval**:
The person's yes, by a button on a local page, to one exact version of a **Workflow** an agent made. A changed **Workflow** needs a new one.
_Avoid_: confirmation, sign-off

**Check-in**:
The program pausing an agent that has done several page actions without progress, to ask the person on a local page whether it may go on. The person can stop it, or let it go on with a note in their own words.
_Avoid_: intervention, interrupt

**Request identity**:
How a **Replay** introduces itself to a website: the browser name and extra headers saved with the **Workflow**, never passwords or cookies.
_Avoid_: headers config, user agent settings

**Practice site**:
A small website that ships with the project, for learning to make a **Recording** and for testing, without touching a real website.
_Avoid_: fixture site, demo site
