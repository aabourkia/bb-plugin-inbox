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
  const dismissedAt = dismissals[thread.id];
  if (dismissedAt !== undefined && thread.latestAttentionAt <= dismissedAt)
    return "over";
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

export interface Entry {
  thread: PluginSidebarThread;
  group: GroupId;
  /** Set on a child listed on its own, to say where it belongs. */
  parent: PluginSidebarThread | null;
  /** Children rolled into this row. */
  children: Entry[];
  /** How many threads below this one, at any depth, are in each group. */
  below: Record<GroupId, number>;
}

/**
 * The top-level rows of each group. A child whose parent is listed is rolled
 * into the parent's row unless it needs the user.
 */
export function groupThreads(
  threads: readonly PluginSidebarThread[],
  options: { projectId: string | null; now: number; dismissals: Dismissals },
) {
  const { projectId, now, dismissals } = options;
  const groups: Record<GroupId, Entry[]> = {
    needs: [],
    failed: [],
    unread: [],
    working: [],
    recent: [],
  };
  const entries = new Map<string, Entry>(
    threads
      .filter(
        (thread) =>
          !thread.isHidden &&
          !thread.isArchived &&
          (projectId === null || thread.projectId === projectId),
      )
      .sort(
        (a, b) =>
          b.latestAttentionAt - a.latestAttentionAt ||
          b.updatedAt - a.updatedAt,
      )
      .map((thread) => [
        thread.id,
        {
          thread,
          group: groupOf(thread, now, dismissals),
          parent: null,
          children: [],
          below: { needs: 0, failed: 0, unread: 0, working: 0, recent: 0 },
        },
      ]),
  );
  for (const entry of entries.values()) {
    const parent = entries.get(entry.thread.parentThreadId ?? "");
    const needsMe = entry.group === "needs" || entry.group === "failed";
    if (parent && !needsMe) {
      parent.children.push(entry);
    } else {
      entry.parent = parent?.thread ?? null;
      groups[entry.group].push(entry);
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
