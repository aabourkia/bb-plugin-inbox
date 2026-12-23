// Inbox: a compact, attention-first replacement for bb's sidebar thread list.
import {
  ThreadTitle,
  definePluginApp,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import type {
  PluginSidebarThread,
  PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyEvent,
  MouseEvent,
  ReactNode,
  RefObject,
} from "react";
import { GROUPS, groupThreads, pathTo, searchGroups } from "./groups";
import type { Dismissals, Entry, GroupId, Place, StateId } from "./groups";
import { useMessageSearch } from "./search";
import type { MessageMatch } from "./search";
import type { rpcContract } from "./server";

const PROJECT_KEY = "bb-plugin-inbox:project";
const GROUPS_KEY = "bb-plugin-inbox:groups";
const EXPANDED_KEY = "bb-plugin-inbox:expanded";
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

/** Group ids and thread ids the user has flipped away from their default. */
function useFlipped(key: string) {
  const [stored, store] = useStored(key, "[]");
  let ids: unknown;
  try {
    ids = JSON.parse(stored);
  } catch {
    ids = [];
  }
  const flipped = new Set<unknown>(Array.isArray(ids) ? ids : []);
  const flip = (id: string) => {
    if (!flipped.delete(id)) flipped.add(id);
    store(JSON.stringify([...flipped]));
  };
  return [flipped, flip] as const;
}

/** Dismissed failures, kept on the server so every device agrees. */
function useDismissals() {
  const rpc = useRpc<typeof rpcContract>();
  const [dismissals, setDismissals] = useState<Dismissals>({});
  const [isLoaded, setLoaded] = useState(false);
  // Merged, not replaced: a load already in flight can be older than a click.
  // If this fails, failures just stay listed until the next load.
  const load = () => {
    rpc.call("dismissals").then((saved) => {
      setLoaded(true);
      setDismissals((current) => {
        const merged = { ...current };
        for (const [id, at] of Object.entries(saved))
          merged[id] = Math.max(at, merged[id] ?? at);
        return merged;
      });
    }, console.error);
  };
  useRealtime("dismissals", load);
  // Signals are not replayed, so load again whenever the connection changes.
  const connection = useRealtimeConnectionState();
  useEffect(load, [connection]);
  const dismiss = ({ id, latestAttentionAt }: PluginSidebarThread) => {
    setDismissals((current) => ({ ...current, [id]: latestAttentionAt }));
    rpc
      .call("dismiss", { threadId: id, failedAt: latestAttentionAt })
      .catch((error) => {
        console.error(error);
        setDismissals(({ [id]: _unsaved, ...rest }) => rest);
        load();
      });
  };
  return { dismissals, isLoaded, dismiss };
}

/**
 * The open thread: where it and its parents stay listed, and what is held open
 * so that its row shows.
 */
interface Pin {
  threadId: string;
  /** Taken before the dismissals arrived, a pin is retaken when they do. */
  isSettled: boolean;
  held: ReadonlyMap<string, Place>;
  group: GroupId | null;
  parents: ReadonlySet<string>;
}

/**
 * The list with the open thread held where it was when it was opened, so that
 * reading it does not move it out from under the user.
 */
function usePinnedGroups(
  threads: readonly PluginSidebarThread[],
  activeThreadId: string | null,
  isSettled: boolean,
  options: { projectId: string | null; now: number; dismissals: Dismissals },
) {
  const [pin, setPin] = useState<Pin | null>(null);
  const list = (held: Pin["held"] = new Map()) =>
    groupThreads(threads, { ...options, held });
  let groups = list(pin?.held);
  let current = pin;
  if (pin?.threadId !== activeThreadId || pin?.isSettled !== isSettled)
    current = null;
  if (activeThreadId !== null && !current) {
    // Taken from what is on screen, so opening a thread moves nothing.
    for (const [group, entries] of Object.entries(groups)) {
      const path = pathTo(entries, activeThreadId);
      if (!path) continue;
      current = {
        threadId: activeThreadId,
        isSettled,
        held: new Map(
          path.map((entry, depth) => [
            entry.thread.id,
            { ...entry.place, ownRow: depth === 0 },
          ]),
        ),
        group: group as GroupId,
        parents: new Set(path.slice(0, -1).map((entry) => entry.thread.id)),
      };
    }
  }
  if (current !== pin) {
    setPin(current);
    groups = list(current?.held);
  }
  return [groups, current, setPin] as const;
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

function Glyph({ group }: { group: StateId }) {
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

/** Told apart as 6px dots. Each has its hue, which grey does not have. */
const PALETTE: readonly { color: string; hue: number | null }[] = [
  { color: "#e5484d", hue: 358 }, // red
  { color: "#e2b007", hue: 46 }, // yellow
  { color: "#2f9e44", hue: 131 }, // green
  { color: "#12b5cb", hue: 187 }, // cyan
  { color: "#3b5bdb", hue: 228 }, // blue
  { color: "#8347c9", hue: 268 }, // purple
  { color: "#d6409f", hue: 322 }, // magenta
  { color: "#8b8d98", hue: null }, // grey
];
/** Hues closer than this, in degrees, can be mistaken for each other. */
const NEAR_HUE = 80;

function paletteSlot(projectId: string) {
  let hash = 0;
  for (const char of projectId)
    hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return hash % PALETTE.length;
}

function isNear(a: number | null, b: number | null) {
  if (a === null || b === null) return a === b;
  const apart = Math.abs(a - b);
  return Math.min(apart, 360 - apart) < NEAR_HUE;
}

/**
 * A colour per project, searching on from the one its id hashes to: first for
 * a colour unlike any taken, then for any free one. Up to as many projects as
 * there are colours, no two share one.
 */
function projectColors(projectIds: Iterable<string>) {
  const colors = new Map<string, string>();
  const taken: (typeof PALETTE)[number][] = [];
  // In id order, so the same projects always get the same colours.
  for (const id of [...new Set(projectIds)].sort()) {
    const start = paletteSlot(id);
    const inTurn = [...PALETTE.slice(start), ...PALETTE.slice(0, start)];
    const pick =
      inTurn.find((one) => !taken.some((used) => isNear(one.hue, used.hue))) ??
      inTurn.find((one) => !taken.includes(one)) ??
      inTurn[0]!;
    taken.push(pick);
    colors.set(id, pick.color);
  }
  return colors;
}

function projectTag(name: string) {
  return name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 3);
}

function Count({
  glyph,
  count,
  label,
}: {
  glyph: string;
  count: number;
  label: string;
}) {
  if (count === 0) return null;
  return (
    <span
      title={`${count} child ${count === 1 ? "thread" : "threads"} ${label}`}
      className="shrink-0 text-[11px] text-muted-foreground"
    >
      {glyph}
      {count}
    </span>
  );
}

/** What every row in the list shares. */
interface ListView {
  projectNames: ReadonlyMap<string, string>;
  colors: ReadonlyMap<string, string>;
  isSearching: boolean;
  showProject: boolean;
  now: number;
  activeThreadId: string | null;
  isCompact: boolean;
  isExpanded: (threadId: string) => boolean;
  onToggle: (threadId: string) => void;
  onOpen: (threadId: string) => void;
  onMarkRead: (thread: PluginSidebarThread) => void;
  onDismiss: (thread: PluginSidebarThread) => void;
}

function ProjectTag({
  projectId,
  view,
}: {
  projectId: string;
  view: ListView;
}) {
  const name = view.projectNames.get(projectId);
  if (!view.showProject || !name) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
      <span
        aria-hidden
        data-project-dot
        className="size-1.5 rounded-full"
        style={{
          backgroundColor:
            view.colors.get(projectId) ??
            PALETTE[paletteSlot(projectId)]!.color,
        }}
      />
      {projectTag(name)}
    </span>
  );
}

function Row({ entry, view }: { entry: Entry; view: ListView }) {
  const { thread, group, parent, children, below } = entry;
  const isFailed = group === "failed";
  // Touch screens always show the actions, so the row makes room for them.
  const actionRoom = !view.isCompact
    ? ""
    : isFailed && thread.isUnread
      ? "pr-20"
      : "pr-14";
  const projectName = view.projectNames.get(thread.projectId);
  const isActive = thread.id === view.activeThreadId;
  const isExpanded = view.isExpanded(thread.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Not while searching: typing must not scroll the box out of sight.
    if (isActive && !view.isSearching)
      rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [isActive]);
  const open = (event: MouseEvent) => {
    // Modified clicks keep the anchor's own behaviour (new tab or window).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    view.onOpen(thread.id);
  };
  return (
    <li>
      <div
        ref={rowRef}
        className={`group relative flex min-h-7 items-center rounded-md hover:bg-sidebar-accent ${isActive ? "bg-sidebar-accent" : ""}`}
      >
        {children.length > 0 && (
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-label={`Child threads of ${thread.displayTitle}`}
            onClick={() => view.onToggle(thread.id)}
            className="absolute inset-y-0 left-0 w-4 text-muted-foreground hover:text-foreground"
          >
            <span
              aria-hidden
              className={`inline-block ${isExpanded ? "rotate-90" : ""}`}
            >
              ›
            </span>
          </button>
        )}
        <a
          href={thread.href}
          data-thread-row={thread.id}
          data-failed={isFailed || undefined}
          onClick={open}
          aria-current={isActive ? "page" : undefined}
          title={
            projectName
              ? `${thread.displayTitle} · ${projectName}`
              : thread.displayTitle
          }
          className={`flex min-w-0 flex-1 flex-col justify-center pl-4 pr-2 ${actionRoom} ${isFailed && !thread.isUnread ? "opacity-60" : ""}`}
        >
          <span className="flex h-7 items-center gap-1.5">
            <span className="flex w-3 shrink-0 justify-center text-xs">
              <Glyph group={group} />
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="min-w-0 truncate text-sm">
                <ThreadTitle threadId={thread.id} />
              </span>
              <Count glyph="◌" count={below.working} label="running" />
              <Count glyph="✓" count={below.unread} label="finished, unread" />
              <Count glyph="✕" count={below.failed} label="failed" />
            </span>
            <ProjectTag projectId={thread.projectId} view={view} />
            <span className="w-6 shrink-0 text-right text-xs text-muted-foreground">
              {age(thread.latestAttentionAt, view.now)}
            </span>
          </span>
          {parent && (
            <span className="-mt-1 truncate pb-1 pl-[18px] text-[11px] text-muted-foreground">
              in: {parent.displayTitle}
            </span>
          )}
        </a>
        <span
          className={`absolute right-1 flex items-center rounded bg-sidebar-accent ${
            view.isCompact || menuOpen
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
              onClick={() => view.onMarkRead(thread)}
            >
              ✓
            </button>
          )}
          {isFailed && (
            <button
              type="button"
              className={ACTION_CLASS}
              aria-label={`Dismiss ${thread.displayTitle}`}
              title="Dismiss"
              onClick={() => view.onDismiss(thread)}
            >
              ⊘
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
      </div>
      {isExpanded && children.length > 0 && (
        <ul className="pl-4">
          {children.map((child) => (
            <Row key={child.thread.id} entry={child} view={view} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-xs text-muted-foreground">{children}</p>;
}

const ROW_SELECTOR = "a[data-thread-row]";

/** Moves focus to the row `step` away from `from`, or to row `step` if `from` is not a row. */
function focusRow(from: Element, step: number, relative = false) {
  const list = from.closest("[data-inbox]");
  const rows = [...(list?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? [])];
  const at = rows.indexOf(from as HTMLElement);
  const next = relative && at >= 0 ? at + step : step;
  rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
}

function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return (
    !!el &&
    (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
  );
}

function SearchBox({
  value,
  onChange,
  isCompact,
  inputRef,
}: {
  value: string;
  onChange: (value: string) => void;
  isCompact: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        enterKeyHint="search"
        aria-label="Search threads"
        placeholder="Search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            // Down from the box goes to the first row.
            event.preventDefault();
            focusRow(event.currentTarget, 0);
            return;
          }
          if (event.key !== "Escape" || !value) return;
          // This Escape clears the search and does nothing else.
          event.preventDefault();
          event.stopPropagation();
          onChange("");
        }}
        // Under 16px, phones zoom the page when the field is focused.
        className={`h-7 w-full rounded-md border border-border bg-background pl-2 pr-7 text-foreground ${isCompact ? "text-[16px]" : "text-xs"}`}
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
          className="absolute inset-y-0 right-0 w-7 text-muted-foreground hover:text-foreground"
        >
          ✕
        </button>
      )}
    </div>
  );
}

function MessageResults({
  search,
  view,
}: {
  search: NonNullable<ReturnType<typeof useMessageSearch>>;
  view: ListView;
}) {
  if (search.status === "ready" && search.matches.length === 0) return null;
  return (
    <section aria-label="In messages">
      <div className="flex h-6 items-center px-2 text-xs font-medium text-muted-foreground">
        In messages
      </div>
      {search.status === "loading" && <Note>Searching messages…</Note>}
      {search.status === "error" && <Note>Could not search messages.</Note>}
      {search.status === "ready" && (
        <ul>
          {search.matches.map((match: MessageMatch) => (
            <li key={match.threadId}>
              <button
                type="button"
                onClick={() => view.onOpen(match.threadId)}
                aria-current={
                  match.threadId === view.activeThreadId ? "page" : undefined
                }
                className="flex w-full flex-col rounded-md py-1 pl-4 pr-2 text-left hover:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent"
              >
                <span className="flex w-full items-center gap-1.5">
                  <span
                    data-thread-title
                    className="min-w-0 flex-1 truncate text-sm"
                  >
                    {match.title}
                  </span>
                  <ProjectTag projectId={match.projectId} view={view} />
                </span>
                <span className="w-full truncate text-[11px] text-muted-foreground">
                  {match.snippet}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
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
  const { dismissals, isLoaded, dismiss } = useDismissals();
  const [storedProject, setProject] = useStored(PROJECT_KEY, "");
  const [flippedGroups, flipGroup] = useFlipped(GROUPS_KEY);
  const [expanded, flipExpanded] = useFlipped(EXPANDED_KEY);
  const [recentLimit, setRecentLimit] = useState(RECENT_PAGE);
  const [typed, setTyped] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const query = typed.trim();
  const isSearching = query !== "";
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  // A deleted project must not leave the list silently filtered to nothing.
  const projectId = projectNames.has(storedProject) ? storedProject : null;
  const [groups, pin, setPin] = usePinnedGroups(
    threads,
    activeThreadId,
    isLoaded,
    { projectId, now, dismissals },
  );

  const shownGroups = isSearching ? searchGroups(groups, query) : groups;
  const titleMatches = new Set(
    Object.values(shownGroups).flatMap((entries) =>
      entries.map((entry) => entry.thread.id),
    ),
  );
  const search = useMessageSearch(
    query,
    (match) =>
      !titleMatches.has(match.threadId) &&
      (projectId === null || match.projectId === projectId),
  );
  const hasNoMatches =
    isSearching &&
    titleMatches.size === 0 &&
    (!search || (search.status === "ready" && search.matches.length === 0));

  const toggleUnread = (threadId: string) => {
    const thread = threads.find((one) => one.id === threadId);
    if (!thread) return;
    const change = thread.isUnread
      ? sdk.threads.markRead
      : sdk.threads.markUnread;
    change({ threadId }).catch(console.error);
  };
  // `r` works anywhere but a text field: on the focused row, else the open thread.
  const toggleOpen = useRef<(target: EventTarget | null) => void>(() => {});
  toggleOpen.current = (target) => {
    const row = (target as HTMLElement | null)?.closest?.<HTMLElement>(
      ROW_SELECTOR,
    );
    const id = row?.dataset.threadRow ?? activeThreadId;
    if (id) toggleUnread(id);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "r" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTyping(event.target)
      )
        return;
      event.preventDefault();
      toggleOpen.current(event.target);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const onListKeyDown = (event: ReactKeyEvent<HTMLDivElement>) => {
    if (
      isTyping(event.target) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    const row = (event.target as HTMLElement).closest<HTMLElement>(
      ROW_SELECTOR,
    );
    const threadId = row?.dataset.threadRow;
    if (event.key === "/") {
      event.preventDefault();
      searchRef.current?.focus();
    } else if (event.key === "j" || event.key === "ArrowDown") {
      event.preventDefault();
      focusRow(event.target as Element, 1, true);
    } else if (event.key === "k" || event.key === "ArrowUp") {
      event.preventDefault();
      focusRow(event.target as Element, -1, true);
    } else if (threadId && event.key === "d") {
      const thread = threads.find((one) => one.id === threadId);
      if (thread && row?.dataset.failed) dismiss(thread);
    }
  };

  if (status === "loading") return <Note>Loading threads…</Note>;
  if (status === "error") return <Note>Could not load threads.</Note>;

  // Pinned threads are listed apart, so look at what state each is in.
  const quiet = GROUPS.every(({ id }) =>
    groups[id].every(
      (entry) => entry.group === "recent" || entry.group === "working",
    ),
  );
  const markRead = (thread: PluginSidebarThread) => {
    // The row stays unread if this fails, so the user can simply retry.
    sdk.threads.markRead({ threadId: thread.id }).catch(console.error);
  };
  // Recent starts closed and the rest open.
  const isOpenByChoice = (id: GroupId) =>
    flippedGroups.has(id) === (id === "recent");
  // What is held open for the open thread can still be closed by hand.
  const toggleGroup = (id: GroupId) => {
    if (pin?.group !== id) return flipGroup(id);
    setPin({ ...pin, group: null });
    if (isOpenByChoice(id)) flipGroup(id);
  };
  const toggleParent = (threadId: string) => {
    if (!pin?.parents.has(threadId)) return flipExpanded(threadId);
    const parents = new Set(pin.parents);
    parents.delete(threadId);
    setPin({ ...pin, parents });
    if (expanded.has(threadId)) flipExpanded(threadId);
  };
  const view: ListView = {
    projectNames,
    colors: projectColors(
      threads
        .filter((thread) => !thread.isHidden && !thread.isArchived)
        .map((thread) => thread.projectId),
    ),
    isSearching,
    showProject: projectId === null,
    now,
    activeThreadId,
    isCompact: isCompactViewport,
    isExpanded: (threadId) =>
      expanded.has(threadId) || (pin?.parents.has(threadId) ?? false),
    onToggle: toggleParent,
    onOpen: (threadId) => {
      navigate.toThread(threadId);
      onNavigate();
    },
    onMarkRead: markRead,
    onDismiss: dismiss,
  };

  return (
    <div
      data-inbox
      onKeyDown={onListKeyDown}
      className="flex flex-col gap-2 px-2 pb-2"
    >
      <div className="flex flex-col gap-1 px-1 text-xs">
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
        <SearchBox
          value={typed}
          onChange={setTyped}
          isCompact={isCompactViewport}
          inputRef={searchRef}
        />
      </div>
      {quiet && !isSearching && <Note>Nothing needs you</Note>}
      {GROUPS.map(({ id, label }) => {
        const all = shownGroups[id];
        if (all.length === 0) return null;
        const isRecent = id === "recent";
        // A search opens every group, so that no match stays out of sight.
        const isOpen = isSearching || pin?.group === id || isOpenByChoice(id);
        // Recent is paged, but always far enough to reach the open thread.
        const shown = !isRecent
          ? all.length
          : Math.max(
              recentLimit,
              all.findIndex((entry) => pin?.held.has(entry.thread.id)) + 1,
            );
        const rows = isOpen ? all.slice(0, shown) : [];
        return (
          <section key={id} aria-label={label}>
            <div className="flex h-6 items-center justify-between px-2 text-xs font-medium text-muted-foreground">
              <button
                type="button"
                aria-expanded={isOpen}
                disabled={isSearching}
                onClick={() => toggleGroup(id)}
                className="flex flex-1 items-center gap-1.5 text-left enabled:hover:text-foreground"
              >
                <span aria-hidden className="w-3 text-center">
                  {isOpen ? "▾" : "▸"}
                </span>
                {label} {all.length}
              </button>
              {id === "unread" && (
                <button
                  type="button"
                  onClick={() => all.forEach(({ thread }) => markRead(thread))}
                  className="font-normal hover:text-foreground"
                >
                  Mark all read
                </button>
              )}
            </div>
            <ul>
              {rows.map((entry) => (
                <Row key={entry.thread.id} entry={entry} view={view} />
              ))}
            </ul>
            {isOpen && all.length > shown && (
              <button
                type="button"
                onClick={() => setRecentLimit(shown + RECENT_PAGE)}
                className="px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              >
                Show more
              </button>
            )}
          </section>
        );
      })}
      {search && <MessageResults search={search} view={view} />}
      {hasNoMatches && <Note>No matches</Note>}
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
