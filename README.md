# bb-plugin-inbox

A compact, attention-first replacement for bb's sidebar thread list. Clicking a
row opens the thread in bb's normal chat pane.

Each thread appears once, in the first group it matches, newest first:

1. **Needs you**: a question or approval is waiting.
2. **Failed**: an unread failure (child threads included), or a queued message that failed to send.
3. **Unread**: new output, and the thread is not running.
4. **Working**: running.
5. **Recent**: read and idle. Collapsed; 20 rows at a time.

Hidden and archived threads are left out. Child threads (`↳`) show only in the
first two groups unless you turn off **Hide child threads unless they need me**.
That toggle and the project filter are remembered per browser.

Hover a row for **Mark read** and bb's own thread menu (archive, delete, pin).

## Install

```
npm install
bb plugin install .
```

The path is read by the bb server. If your server is another machine, put the
checkout there and install that path.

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
