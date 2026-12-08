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

// bb adds status kinds over time, so each check lists the values it knows and
// anything else falls through to the next group.
const FAILED_INDICATORS: readonly string[] = ["unread-error", "queued-failed"];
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

function groupOf(thread: PluginSidebarThread): GroupId {
  if (thread.hasPendingInteraction) return "needs";
  // bb sets "unread-error" on root threads only, so check the status too.
  if (
    FAILED_INDICATORS.includes(thread.indicator) ||
    thread.queuedWork === "failed" ||
    (thread.status === "error" && thread.isUnread)
  )
    return "failed";
  if (isRunning(thread)) return "working";
  return thread.isUnread ? "unread" : "recent";
}

export function groupThreads(
  threads: readonly PluginSidebarThread[],
  options: { projectId: string | null; hideChildren: boolean },
) {
  const groups: Record<GroupId, PluginSidebarThread[]> = {
    needs: [],
    failed: [],
    unread: [],
    working: [],
    recent: [],
  };
  const visible = threads
    .filter(
      (thread) =>
        !thread.isHidden &&
        !thread.isArchived &&
        (options.projectId === null || thread.projectId === options.projectId),
    )
    .sort(
      (a, b) =>
        b.latestAttentionAt - a.latestAttentionAt || b.updatedAt - a.updatedAt,
    );
  for (const thread of visible) {
    const group = groupOf(thread);
    const needsMe = group === "needs" || group === "failed";
    if (options.hideChildren && thread.parentThreadId !== null && !needsMe)
      continue;
    groups[group].push(thread);
  }
  return groups;
}
