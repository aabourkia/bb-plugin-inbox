// Inbox: a compact, attention-first replacement for bb's sidebar thread list.
import {
  ThreadTitle,
  definePluginApp,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import type {
  PluginSidebarThread,
  PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { GROUPS, groupThreads } from "./groups";
import type { GroupId } from "./groups";

const PROJECT_KEY = "bb-plugin-inbox:project";
const HIDE_CHILDREN_KEY = "bb-plugin-inbox:hide-children";
const RECENT_PAGE = 20;
const ACTION_CLASS =
  "flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground";

/** A per-client preference. Storage can be unavailable, so it is best effort. */
function useStored(key: string, fallback: string) {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  });
  const store = (next: string) => {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // The choice still applies until the list remounts.
    }
  };
  return [value, store] as const;
}

/** The current time, refreshed so ages do not go stale on a quiet list. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function age(from: number, now: number) {
  const minutes = Math.floor((now - from) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 14) return `${Math.floor(minutes / (60 * 24))}d`;
  return `${Math.floor(minutes / (60 * 24 * 7))}w`;
}

function Glyph({ group }: { group: GroupId }) {
  if (group === "working")
    return (
      <span
        aria-hidden
        className="size-2.5 animate-spin rounded-full border border-muted-foreground border-t-transparent"
      />
    );
  const glyph = {
    needs: ["?", "font-semibold text-foreground"],
    failed: ["✕", "text-destructive"],
    unread: ["•", "text-foreground"],
    recent: ["○", "text-muted-foreground"],
  }[group];
  return (
    <span aria-hidden className={glyph[1]}>
      {glyph[0]}
    </span>
  );
}

interface RowProps {
  thread: PluginSidebarThread;
  group: GroupId;
  projectName: string | undefined;
  now: number;
  isActive: boolean;
  isCompact: boolean;
  onOpen: () => void;
  onMarkRead: () => void;
}

function Row({
  thread,
  group,
  projectName,
  now,
  isActive,
  isCompact,
  onOpen,
  onMarkRead,
}: RowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const open = (event: MouseEvent) => {
    // Modified clicks keep the anchor's own behaviour (new tab or window).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen();
  };
  return (
    <li
      className={`group relative flex h-7 items-center rounded-md hover:bg-sidebar-accent ${isActive ? "bg-sidebar-accent" : ""}`}
    >
      <a
        href={thread.href}
        onClick={open}
        aria-current={isActive ? "page" : undefined}
        className={`flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 ${isCompact ? "pr-14" : ""}`}
      >
        <span className="flex w-3 shrink-0 justify-center text-xs">
          <Glyph group={group} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm">
          {thread.parentThreadId !== null && (
            <span className="mr-1 text-muted-foreground">↳</span>
          )}
          <ThreadTitle threadId={thread.id} />
        </span>
        <span className="max-w-16 shrink-0 truncate text-[11px] text-muted-foreground">
          {projectName}
        </span>
        <span className="w-6 shrink-0 text-right text-xs text-muted-foreground">
          {age(thread.latestAttentionAt, now)}
        </span>
      </a>
      <span
        className={`absolute right-1 flex items-center rounded bg-sidebar-accent ${
          isCompact || menuOpen
            ? ""
            : "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
        }`}
      >
        {thread.isUnread && (
          <button
            type="button"
            className={ACTION_CLASS}
            aria-label={`Mark ${thread.displayTitle} read`}
            title="Mark read"
            onClick={onMarkRead}
          >
            ✓
          </button>
        )}
        <ThreadActionsMenu
          thread={{
            id: thread.id,
            projectId: thread.projectId,
            parentThreadId: thread.parentThreadId,
            parentNotifications: thread.parentNotifications,
            archivedAt: thread.archivedAt,
            pinnedAt: thread.pinnedAt,
            sectionId: thread.sectionId,
            isUnread: thread.isUnread,
            status: thread.status,
            environment: thread.environment?.id
              ? { id: thread.environment.id, path: thread.environment.path }
              : null,
          }}
          onOpenChange={setMenuOpen}
          trigger={(props) => (
            <button
              {...props}
              className={`${ACTION_CLASS} ${props.className ?? ""}`}
              aria-label={`Actions for ${thread.displayTitle}`}
            >
              ⋯
            </button>
          )}
        />
      </span>
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-xs text-muted-foreground">{children}</p>;
}

function InboxList({
  activeThreadId,
  isCompactViewport,
  onNavigate,
}: PluginThreadListProps) {
  const { status, threads, projects } = useSidebarThreads();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const now = useNow();
  const [storedProject, setProject] = useStored(PROJECT_KEY, "");
  const [storedHide, setHide] = useStored(HIDE_CHILDREN_KEY, "true");
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentLimit, setRecentLimit] = useState(RECENT_PAGE);

  if (status === "loading") return <Note>Loading threads…</Note>;
  if (status === "error") return <Note>Could not load threads.</Note>;

  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  // A deleted project must not leave the list silently filtered to nothing.
  const projectId = projectNames.has(storedProject) ? storedProject : null;
  const hideChildren = storedHide !== "false";
  const groups = groupThreads(threads, { projectId, hideChildren });
  const quiet = GROUPS.every(
    ({ id }) => id === "recent" || groups[id].length === 0,
  );
  const markRead = (thread: PluginSidebarThread) => {
    // The row stays unread if this fails, so the user can simply retry.
    sdk.threads.markRead({ threadId: thread.id }).catch(console.error);
  };

  return (
    <div className="flex flex-col gap-2 px-2 pb-2">
      <div className="flex flex-col gap-1 px-1 text-xs text-muted-foreground">
        <select
          aria-label="Project"
          value={projectId ?? ""}
          onChange={(event) => setProject(event.target.value)}
          className="h-7 w-full rounded-md border border-border bg-background px-1.5 text-foreground"
        >
          <option value="">All projects</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={hideChildren}
            onChange={(event) => setHide(String(event.target.checked))}
          />
          Hide child threads unless they need me
        </label>
      </div>
      {quiet && <Note>Nothing needs you</Note>}
      {GROUPS.map(({ id, label }) => {
        const all = groups[id];
        if (all.length === 0) return null;
        const isRecent = id === "recent";
        const rows = !isRecent
          ? all
          : recentOpen
            ? all.slice(0, recentLimit)
            : [];
        const heading = `${label} ${all.length}`;
        return (
          <section key={id} aria-label={label}>
            <div className="flex h-6 items-center justify-between px-2 text-xs font-medium text-muted-foreground">
              {isRecent ? (
                <button
                  type="button"
                  aria-expanded={recentOpen}
                  onClick={() => setRecentOpen(!recentOpen)}
                  className="hover:text-foreground"
                >
                  {heading} {recentOpen ? "▾" : "▸"}
                </button>
              ) : (
                <span>{heading}</span>
              )}
              {id === "unread" && (
                <button
                  type="button"
                  onClick={() => all.forEach(markRead)}
                  className="font-normal hover:text-foreground"
                >
                  Mark all read
                </button>
              )}
            </div>
            <ul>
              {rows.map((thread) => (
                <Row
                  key={thread.id}
                  thread={thread}
                  group={id}
                  projectName={projectNames.get(thread.projectId)}
                  now={now}
                  isActive={thread.id === activeThreadId}
                  isCompact={isCompactViewport}
                  onOpen={() => {
                    navigate.toThread(thread.id);
                    onNavigate();
                  }}
                  onMarkRead={() => markRead(thread)}
                />
              ))}
            </ul>
            {isRecent && recentOpen && all.length > recentLimit && (
              <button
                type="button"
                onClick={() => setRecentLimit(recentLimit + RECENT_PAGE)}
                className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              >
                Show more
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "inbox",
    title: "Inbox",
    description: "Threads that need you first.",
    component: InboxList,
  });
});
