import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

/**
 * In priority order: a thread goes in the first one it matches. Pinned comes
 * first and takes every pinned thread, whatever state it is in.
 */
export const GROUPS = [
  { id: "pinned", label: "Pinned" },
  { id: "needs", label: "Needs you" },
  { id: "failed", label: "Failed" },
  { id: "unread", label: "Unread" },
  { id: "working", label: "Working" },
  { id: "recent", label: "Recent" },
] as const;

export type GroupId = (typeof GROUPS)[number]["id"];
/** What a thread is doing, as opposed to where it is listed. */
export type StateId = Exclude<GroupId, "pinned">;

const emptyGroups = (): Record<GroupId, Entry[]> => ({
  pinned: [],
  needs: [],
  failed: [],
  unread: [],
  working: [],
  recent: [],
});

/** threadId → the time of the failure the user dismissed. */
export type Dismissals = Readonly<Record<string, number>>;

const FAILURE_LIFETIME_MS = 7 * 24 * 60 * 60_000;

// bb adds status kinds over time, so each check lists the values it knows and
// anything else falls through to the next group.
const BUSY_STATUSES: readonly string[] = [
  "starting",
  "active",
  "stopping",
  "provisioning",
];

function isRunning({ status, runtimeStatus, activity }: PluginSidebarThread) {
  return (
    BUSY_STATUSES.includes(status) ||
    BUSY_STATUSES.includes(runtimeStatus) ||
    Object.values(activity).some((count) => count > 0)
  );
}

/**
 * Whether a thread's last turn or queued send failed ("none" if not), and if
 * so, whether the user still has to look at it.
 *
 * latestAttentionAt is when a turn failed. updatedAt is not: reading a thread
 * moves it.
 */
/** Whether the user dismissed the failure this thread shows now. */
function isDismissed(thread: PluginSidebarThread, dismissals: Dismissals) {
  const dismissedAt = dismissals[thread.id];
  return dismissedAt !== undefined && thread.latestAttentionAt <= dismissedAt;
}

function failureOf(
  thread: PluginSidebarThread,
  now: number,
  dismissals: Dismissals,
): "none" | "open" | "over" {
  // bb sets "unread-error" on unread root threads only, so check the status too.
  const errored =
    thread.status === "error" || thread.indicator === "unread-error";
  const unsent =
    thread.queuedWork === "failed" || thread.indicator === "queued-failed";
  if (!errored && !unsent) return "none";
  if (isDismissed(thread, dismissals)) return "over";
  // A failed send has no time of its own and may not move latestAttentionAt,
  // so take the later time rather than hide a new one on an old thread.
  const failedAt = errored
    ? thread.latestAttentionAt
    : Math.max(thread.latestAttentionAt, thread.updatedAt);
  return now - failedAt < FAILURE_LIFETIME_MS ? "open" : "over";
}

function groupOf(
  thread: PluginSidebarThread,
  now: number,
  dismissals: Dismissals,
  isWaitingOnChildren = false,
): StateId {
  if (thread.hasPendingInteraction) return "needs";
  const failure = failureOf(thread, now, dismissals);
  if (failure === "open") return "failed";
  if (isRunning(thread)) return "working";
  if (thread.isUnread && failure === "none") return "unread";
  // Unread output outranks this, so its dot is not lost.
  return isWaitingOnChildren ? "working" : "recent";
}

/** The threads with a running thread somewhere below them. */
function withRunningChildren(threads: readonly PluginSidebarThread[]) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const waiting = new Set<string>();
  for (const thread of threads.filter(isRunning)) {
    let above = byId.get(thread.parentThreadId ?? "");
    // Stopping at a known one also ends a parent loop.
    while (above && !waiting.has(above.id)) {
      waiting.add(above.id);
      above = byId.get(above.parentThreadId ?? "");
    }
  }
  return waiting;
}

/** Where a thread was listed when the user opened it. */
export interface Place {
  group: GroupId;
  ownRow: boolean;
  latestAttentionAt: number;
  updatedAt: number;
}

export interface Entry {
  thread: PluginSidebarThread;
  /** The group its state puts it in now, counting what runs below it. */
  group: StateId;
  /** The same by its own state alone, which is what parents count. */
  own: StateId;
  /**
   * The group and sort times it is listed by: Pinned if pinned, else its
   * state, unless held.
   */
  place: Place;
  /** Set on a child listed on its own, to say where it belongs. */
  parent: PluginSidebarThread | null;
  /** Children rolled into this row. */
  children: Entry[];
  /** How many threads below this one, at any depth, are in each group. */
  below: Record<StateId, number>;
}

const newestFirst = (a: Entry, b: Entry) =>
  b.place.latestAttentionAt - a.place.latestAttentionAt ||
  b.place.updatedAt - a.place.updatedAt;

/** The user's own order among pins, then the latest pin first, as bb does. */
const pinOrder = (a: Entry, b: Entry) => {
  const [x, y] = [a.thread, b.thread];
  if (x.pinSortKey !== y.pinSortKey) {
    if (x.pinSortKey === null) return 1;
    if (y.pinSortKey === null) return -1;
    return x.pinSortKey < y.pinSortKey ? -1 : 1;
  }
  return (y.pinnedAt ?? 0) - (x.pinnedAt ?? 0) || newestFirst(a, b);
};

const sortGroup = (id: GroupId) => (id === "pinned" ? pinOrder : newestFirst);

/**
 * The top-level rows of each group. A child whose parent is listed is rolled
 * into the parent's row unless it needs the user. Held threads stay where they
 * were, whatever their state is now.
 */
export function groupThreads(
  threads: readonly PluginSidebarThread[],
  options: {
    projectId: string | null;
    now: number;
    dismissals: Dismissals;
    held: ReadonlyMap<string, Place>;
  },
) {
  const { projectId, now, dismissals, held } = options;
  const groups = emptyGroups();
  const visible = threads.filter(
    (thread) => !thread.isHidden && !thread.isArchived,
  );
  // Taken before the project filter: a child in another project still counts.
  const waiting = withRunningChildren(visible);
  const toEntry = (thread: PluginSidebarThread): Entry => {
    const group = groupOf(thread, now, dismissals, waiting.has(thread.id));
    const isPinned = thread.isPinned;
    const heldPlace = held.get(thread.id);
    // Dismissing is asking for the thread to move, so it ends the hold. So
    // does pinning or unpinning it.
    const hold =
      isDismissed(thread, dismissals) ||
      (heldPlace?.group === "pinned") !== isPinned
        ? undefined
        : heldPlace;
    return {
      thread,
      group,
      own: groupOf(thread, now, dismissals),
      place: hold ?? {
        group: isPinned ? "pinned" : group,
        // A pinned thread is listed on its own, wherever its parent is.
        ownRow: isPinned || group === "needs" || group === "failed",
        latestAttentionAt: thread.latestAttentionAt,
        updatedAt: thread.updatedAt,
      },
      parent: null,
      children: [],
      below: { needs: 0, failed: 0, unread: 0, working: 0, recent: 0 },
    };
  };
  const entries = new Map(
    visible
      .filter((thread) => projectId === null || thread.projectId === projectId)
      .map(toEntry)
      .sort(newestFirst)
      .map((entry) => [entry.thread.id, entry]),
  );
  for (const entry of entries.values()) {
    const parent = entries.get(entry.thread.parentThreadId ?? "");
    if (parent && !entry.place.ownRow) {
      parent.children.push(entry);
    } else {
      entry.parent = parent?.thread ?? null;
      groups[entry.place.group].push(entry);
    }
    // The seen set stops a parent loop from hanging the list.
    const seen = new Set([entry.thread.id]);
    let above = parent;
    while (above && !seen.has(above.thread.id)) {
      above.below[entry.own] += 1;
      seen.add(above.thread.id);
      above = entries.get(above.thread.parentThreadId ?? "");
    }
  }
  groups.pinned.sort(pinOrder);
  return groups;
}

/** The rows from a top-level one down to a thread's, or null if not listed. */
export function pathTo(
  entries: readonly Entry[],
  threadId: string,
): Entry[] | null {
  for (const entry of entries) {
    if (entry.thread.id === threadId) return [entry];
    const below = pathTo(entry.children, threadId);
    if (below) return [entry, ...below];
  }
  return null;
}

/**
 * Every matching thread as a row of its own, so none stays rolled up out of
 * sight. A child names its parent.
 */
export function searchGroups(groups: Record<GroupId, Entry[]>, query: string) {
  const needle = query.toLowerCase();
  const found = emptyGroups();
  const visit = (entry: Entry, parent: PluginSidebarThread | null) => {
    if (entry.thread.displayTitle.toLowerCase().includes(needle))
      found[entry.place.group].push({ ...entry, parent, children: [] });
    for (const child of entry.children) visit(child, entry.thread);
  };
  for (const entries of Object.values(groups))
    for (const entry of entries) visit(entry, entry.parent);
  for (const [id, entries] of Object.entries(found))
    entries.sort(sortGroup(id as GroupId));
  return found;
}
