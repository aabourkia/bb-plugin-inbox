# bb-plugin-inbox

A compact, attention-first replacement for bb's sidebar thread list. Clicking a
row opens the thread in bb's normal chat pane.

Each thread is in the first group it matches, newest first:

1. **Pinned**: pinned in bb, in the order you gave them (then latest pin first).
2. **Needs you**: a question or approval is waiting.
3. **Failed**: the last turn ended in an error, or a queued message failed to send.
4. **Unread**: new output, and the thread is not running.
5. **Working**: running, or read with a running thread below it.
6. **Recent**: everything else; 20 rows at a time.

A pinned thread is listed only in Pinned, whatever state it is in. Its row
still shows that state (`?` asking, `✕` failed, `•` unread, spinner running),
and Mark read and Dismiss work there. "Nothing needs you" is shown only if no
pinned thread needs you either. Pin and unpin from the row's ⋯ menu.

Click a group header to collapse it. The count stays visible. Recent starts
collapsed.

Hidden and archived threads are left out.

A read parent with a running child (at any depth) is in **Working** even if it is
idle, so a coordinator waiting on its children never sinks into collapsed Recent.
An unread one stays in **Unread** and shows the running count (`◌1`).

## Search

The box under the project filter searches within that filter.

- **Titles** filter as you type. Every match gets its own row in its group, with
  `in: <parent>` for a child, and collapsed groups open while you search.
- **In messages** lists up to 20 other threads where the text was said, with a
  line of the message. It starts after a short pause, from 2 characters.
  Archived threads are left out. bb returns only its 50 best matches across all
  projects, so a common word or a project filter can miss some.

Opening a result goes to the thread, not to the message. Esc or ✕ clears.

## The open thread

The thread you have open stays where it was, even once it is read, until you
open another one. Opening a thread from a link expands its group and parents and
scrolls to it. A project filter that excludes it still applies. Dismissing it
moves it at once.

## Failed

Reading a failure does not remove it: it stays in Failed, dimmed. It leaves when
you **Dismiss** it (⊘, to Recent), archive the thread, or the thread runs again.
Failures older than 7 days drop to Recent by themselves. Dismissals are kept on
the bb server, so your devices agree, and a new failure shows up again.

## Child threads

A child gets its own row only in **Pinned** (if it is pinned), **Needs you** and
**Failed**, with
`in: <parent>` under its title. Otherwise it is rolled into its parent's row:

- `◌3` running, `✓2` finished and unread, `✕1` failed (counted at any depth)
- `›` shows the rolled-in children underneath

A child whose parent is not in the list (archived, deleted, hidden or filtered
out) is a normal row.

## Rows

The coloured dot and three letters stand for the project; hover for the full
name. Up to 8 projects get 8 different colours. They are hidden when the list is filtered to one project. Hover a row for
**Mark read**, **Dismiss** and bb's own thread menu (archive, delete, pin).

The project filter, collapsed groups and expanded parents are remembered per
browser.

## Keyboard

- **r**: toggle read/unread. Works anywhere except a text field (so not while
  typing a message): on the focused row, else on the open thread.

With focus in the list (Tab into it, or ↓ from the search box):

- **j** / **↓**, **k** / **↑**: next and previous row
- **Enter**: open the row
- **d**: dismiss the focused row if it has failed (in Failed or Pinned)
- **/**: focus the search box (↓ goes back to the rows)

## Install

```
bb plugin install git:github.com/aabourkia/bb-plugin-inbox@main
bb plugin update inbox      # later, to take new commits on main
```

To run a local checkout instead (the path is read by the bb server):

```
npm install
bb plugin install .
```

## Switch lists

Installing makes Inbox the sidebar list while `sidebar.threadListProvider` is
`__automatic__`. Choose under **Settings → Appearance → Sidebar**, or:

```
bb settings ui set sidebar.threadListProvider thread-list/thread-list   # bb's list
bb settings ui set sidebar.threadListProvider inbox/inbox               # Inbox
```

## Develop

```
npm test
npm run typecheck
bb plugin build
bb plugin reload inbox
```
