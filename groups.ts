import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

/** In priority order: a thread goes in the first one it matches. */
export const GROUPS = [
  { id: "needs", label: "Needs you" },
  { id: "failed", label: "Failed" },
  { id: "unread", label: "Unread" },
  { id: "working", label: "Working" },
  { id: "recent", label: "Recent" },
] as const;

export type GroupId = (typeof GROUPS)[number]["id"];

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
): GroupId {
  if (thread.hasPendingInteraction) return "needs";
  const failure = failureOf(thread, now, dismissals);
  if (failure === "open") return "failed";
  if (isRunning(thread)) return "working";
  return thread.isUnread && failure === "none" ? "unread" : "recent";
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
  /** The thread's state now. */
  group: GroupId;
  /** The group and sort times it is listed by: its state, unless held. */
  place: Place;
  /** Set on a child listed on its own, to say where it belongs. */
  parent: PluginSidebarThread | null;
  /** Children rolled into this row. */
  children: Entry[];
  /** How many threads below this one, at any depth, are in each group. */
  below: Record<GroupId, number>;
}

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
  const groups: Record<GroupId, Entry[]> = {
    needs: [],
    failed: [],
    unread: [],
    working: [],
    recent: [],
  };
  const toEntry = (thread: PluginSidebarThread): Entry => {
    const group = groupOf(thread, now, dismissals);
    // Dismissing is asking for the thread to move, so it ends the hold.
    const hold = isDismissed(thread, dismissals)
      ? undefined
      : held.get(thread.id);
    return {
      thread,
      group,
      place: hold ?? {
        group,
        ownRow: group === "needs" || group === "failed",
        latestAttentionAt: thread.latestAttentionAt,
        updatedAt: thread.updatedAt,
      },
      parent: null,
      children: [],
      below: { needs: 0, failed: 0, unread: 0, working: 0, recent: 0 },
    };
  };
  const entries = new Map(
    threads
      .filter(
        (thread) =>
          !thread.isHidden &&
          !thread.isArchived &&
          (projectId === null || thread.projectId === projectId),
      )
      .map(toEntry)
      .sort(
        (a, b) =>
          b.place.latestAttentionAt - a.place.latestAttentionAt ||
          b.place.updatedAt - a.place.updatedAt,
      )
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
      above.below[entry.group] += 1;
      seen.add(above.thread.id);
      above = entries.get(above.thread.parentThreadId ?? "");
    }
  }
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
