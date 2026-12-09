# Webcrawler

A person shows the crawler once how to reach the data they want on a website; the crawler then repeats it by itself, on demand or on a schedule.

## Language

**Workflow**:
The steps a person takes on a website to reach the data they want, saved so they can be replayed and scheduled.
_Avoid_: script, flow, user journey

**Recording**:
One capture of a person showing a **Workflow** once in the browser, from which the **Workflow** is made.
_Avoid_: bundle, session

**Recording folder**:
The folder on disk that holds one **Recording**, the **Workflow** made from it, and the results of its **Replays**.
_Avoid_: bundle dir, recording dir, output folder

**Replay**:
One execution of a **Workflow** without the person, by hand or on a schedule, that produces **Items**.
_Avoid_: run, execution

**Unattended test**:
A one-time test made straight after a **Recording**, in a visible browser window, to confirm the **Workflow** can run without the person. It passing does not guarantee a hidden **Replay** works: some sites refuse hidden browsers.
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

**Request identity**:
How a **Replay** introduces itself to a website: the browser name and extra headers saved with the **Workflow**, never passwords or cookies.
_Avoid_: headers config, user agent settings

**Practice site**:
A small website that ships with the project, for learning to make a **Recording** and for testing, without touching a real website.
_Avoid_: fixture site, demo site
