// @vitest-environment jsdom
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "./server";

const app = await loadPluginApp(() => import("./app"));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// Failures expire after a week, so fixtures happen "a minute ago".
const NOW = Date.now() - 60_000;
const DAY = 86_400_000;

function thread(id: string, over: Partial<PluginSidebarThread> = {}) {
  return {
    id,
    projectId: "p1",
    title: id,
    titleFallback: null,
    displayTitle: id,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    parentNotifications: "auto",
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "claude-code",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/p1/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastReadAt: NOW,
    latestAttentionAt: NOW,
    ...over,
  } satisfies PluginSidebarThread;
}

const projects = [
  {
    id: "p1",
    name: "Alpha",
    isPersonal: false,
    href: "/a",
    settingsHref: "/as",
  },
  {
    id: "p2",
    name: "Beta",
    isPersonal: false,
    href: "/b",
    settingsHref: "/bs",
  },
];

/** The real server.ts on a fake host, reachable the way a client reaches it. */
async function startServer() {
  const { bb, harness } = createFakePluginHost({ pluginId: "inbox" });
  await plugin(bb);
  return {
    harness,
    rpc: {
      dismissals: () => harness.callRpc("dismissals", null),
      dismiss: (input: unknown) => harness.callRpc("dismiss", input),
    },
  };
}

interface SearchArgs {
  query: string;
  limitPerGroup?: string;
  signal?: AbortSignal;
}

/** One result of bb's thread search: a thread that matched in a message. */
function hit(
  id: string,
  text = `${id} says needle`,
  over: Record<string, unknown> = {},
  sourceKind = "assistant_message",
) {
  const at = text.indexOf("needle");
  return {
    thread: {
      id,
      projectId: "p1",
      title: id,
      titleFallback: null,
      visibility: "visible",
      archivedAt: null,
      deletedAt: null,
      ...over,
    },
    matches: [
      {
        sourceKind,
        text,
        highlightRanges: at < 0 ? [] : [{ start: at, end: at + 6 }],
        sourceSeq: 4,
      },
    ],
  };
}

function found(...results: ReturnType<typeof hit>[]) {
  return {
    active: { total: results.length, results },
    archived: { total: 0, results: [] },
  };
}

function render(
  threads: PluginSidebarThread[],
  options: {
    activeThreadId?: string | null;
    onNavigate?: () => void;
    markRead?: (args: { threadId: string }) => unknown;
    server?: Awaited<ReturnType<typeof startServer>>;
    search?: (args: SearchArgs) => Promise<unknown>;
    projects?: typeof projects;
  } = {},
) {
  return renderSlot(
    app.threadLists[0]!,
    {
      activeThreadId: options.activeThreadId ?? null,
      activeProjectId: null,
      isCompactViewport: false,
      onNavigate: options.onNavigate ?? (() => {}),
      searchQuery: "",
    },
    {
      sidebarThreads: { threads, projects: options.projects ?? projects },
      rpc: options.server?.rpc ?? {
        dismissals: () => ({}),
        dismiss: () => null,
      },
      sdk: {
        threads: {
          markRead: (options.markRead ?? (async () => ({}))) as never,
          search: (options.search ?? (async () => found())) as never,
        },
      },
    },
  );
}

type Slot = ReturnType<typeof render>;

/** Row titles of one group, in on-screen order. */
function titles(slot: Slot, group: string) {
  const region = slot.queryByRole("region", { name: group });
  if (!region) return [];
  return [...region.querySelectorAll("[data-thread-title]")].map(
    (node) => node.textContent,
  );
}

describe("grouping", () => {
  it("puts each thread in the first matching group", () => {
    const slot = render([
      thread("ask", {
        hasPendingInteraction: true,
        indicator: "unread-error",
        isUnread: true,
        status: "active",
      }),
      thread("boom", { indicator: "unread-error", isUnread: true }),
      thread("stuck", { queuedWork: "failed", indicator: "queued-failed" }),
      thread("fresh", { isUnread: true, indicator: "unread-success" }),
      thread("busy", { isUnread: true, status: "active" }),
      thread("bg", {
        activity: {
          workflows: 0,
          backgroundAgents: 1,
          backgroundCommands: 0,
          planMode: 0,
        },
      }),
      thread("old", { indicator: "something-new" as never }),
    ]);

    expect(titles(slot, "Needs you")).toEqual(["ask"]);
    expect(titles(slot, "Failed")).toEqual(["boom", "stuck"]);
    expect(titles(slot, "Unread")).toEqual(["fresh"]);
    expect(titles(slot, "Working")).toEqual(["busy", "bg"]);
    fireEvent.click(slot.getByRole("button", { name: /^Recent/ }));
    expect(titles(slot, "Recent")).toEqual(["old"]);
  });

  it("does not call an idle thread working while its host is away", () => {
    const slot = render([
      thread("away", { runtimeStatus: "waiting-for-host", isUnread: true }),
    ]);

    expect(titles(slot, "Unread")).toEqual(["away"]);
  });

  it("sorts newest first by latestAttentionAt, then updatedAt", () => {
    const slot = render([
      thread("older", { isUnread: true, latestAttentionAt: 10, updatedAt: 99 }),
      thread("tie-low", {
        isUnread: true,
        latestAttentionAt: 20,
        updatedAt: 1,
      }),
      thread("tie-high", {
        isUnread: true,
        latestAttentionAt: 20,
        updatedAt: 2,
      }),
    ]);

    expect(titles(slot, "Unread")).toEqual(["tie-high", "tie-low", "older"]);
  });

  it("hides hidden and archived threads", () => {
    const slot = render([
      thread("shown", { isUnread: true }),
      thread("secret", { isUnread: true, isHidden: true }),
      thread("gone", { isUnread: true, isArchived: true }),
    ]);

    expect(titles(slot, "Unread")).toEqual(["shown"]);
  });

  it("says nothing needs you when only recent threads remain", () => {
    const slot = render([thread("old")]);

    slot.getByText("Nothing needs you");
    expect(slot.queryByRole("region", { name: "Unread" })).toBeNull();
    expect(titles(slot, "Recent")).toEqual([]);
  });

  it("caps recent at 20 until asked for more", () => {
    const slot = render(Array.from({ length: 25 }, (_, i) => thread(`r${i}`)));

    fireEvent.click(slot.getByRole("button", { name: /^Recent/ }));
    expect(titles(slot, "Recent")).toHaveLength(20);
    fireEvent.click(slot.getByRole("button", { name: "Show more" }));
    expect(titles(slot, "Recent")).toHaveLength(25);
    expect(slot.queryByRole("button", { name: "Show more" })).toBeNull();
  });
});

describe("pinned", () => {
  const pinned = (id: string, over: Partial<PluginSidebarThread> = {}) =>
    thread(id, { isPinned: true, pinnedAt: 100, ...over });

  it("lists pinned threads first, whatever state they are in", () => {
    const slot = render([
      thread("fresh", { isUnread: true }),
      pinned("old-pin"),
      pinned("busy-pin", { status: "active" }),
      pinned("ask-pin", { hasPendingInteraction: true }),
    ]);

    expect(
      slot.getAllByRole("region").map((r) => r.getAttribute("aria-label")),
    ).toEqual(["Pinned", "Unread"]);
    expect(titles(slot, "Pinned").sort()).toEqual([
      "ask-pin",
      "busy-pin",
      "old-pin",
    ]);
    expect(titles(slot, "Needs you")).toEqual([]);
    expect(titles(slot, "Unread")).toEqual(["fresh"]);
  });

  it("orders pins by the user's order, then the latest pin first", () => {
    const slot = render([
      pinned("early", { pinnedAt: 1 }),
      pinned("late", { pinnedAt: 3 }),
      pinned("second", { pinnedAt: 2, pinSortKey: "b" }),
      pinned("first", { pinnedAt: 9, pinSortKey: "a" }),
    ]);

    expect(titles(slot, "Pinned")).toEqual([
      "first",
      "second",
      "late",
      "early",
    ]);
  });

  it("shows the state of a pinned thread on its row", () => {
    const slot = render([
      pinned("boom", { indicator: "unread-error", isUnread: true }),
    ]);

    slot.getByRole("button", { name: "Dismiss boom" });
    slot.getByRole("button", { name: "Mark boom read" });
  });

  it("dismisses a pinned failure with d, and keeps it pinned", () => {
    const dismiss = vi.fn(() => null);
    const slot = renderSlot(
      app.threadLists[0]!,
      {
        activeThreadId: null,
        activeProjectId: null,
        isCompactViewport: false,
        onNavigate: () => {},
        searchQuery: "",
      },
      {
        sidebarThreads: {
          threads: [pinned("boom", { indicator: "unread-error" })],
          projects,
        },
        rpc: { dismissals: () => ({}), dismiss },
        sdk: { threads: { markRead: (async () => ({})) as never } },
      },
    );

    fireEvent.keyDown(slot.container.querySelector("a[data-thread-row=boom]")!, {
      key: "d",
    });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(titles(slot, "Pinned")).toEqual(["boom"]);
  });

  it("says nothing needs you only when no pinned thread does", () => {
    const quiet = render([pinned("calm"), pinned("busy", { status: "active" })]);
    quiet.getByText("Nothing needs you");
    cleanup();

    const loud = render([pinned("ask", { hasPendingInteraction: true })]);
    expect(loud.queryByText("Nothing needs you")).toBeNull();
  });

  it("gives a pinned child its own row, and leaves other children rolled up", () => {
    const slot = render([
      thread("parent"),
      pinned("kept", { parentThreadId: "parent" }),
      thread("plain", { parentThreadId: "parent" }),
    ]);

    expect(titles(slot, "Pinned")).toEqual(["kept"]);
    slot.getByText("in: parent");
    expect(titles(slot, "Recent")).toEqual([]);
  });
});

describe("filters", () => {
  it("filters by project and remembers the choice", () => {
    const threads = [
      thread("a", { isUnread: true }),
      thread("b", { isUnread: true, projectId: "p2" }),
    ];
    const first = render(threads);

    fireEvent.change(first.getByRole("combobox", { name: "Project" }), {
      target: { value: "p2" },
    });
    expect(titles(first, "Unread")).toEqual(["b"]);

    first.lifecycle.unmount();
    expect(titles(render(threads), "Unread")).toEqual(["b"]);
  });

  it("falls back to all projects when the saved one is gone", () => {
    localStorage.setItem("bb-plugin-inbox:project", "p-deleted");
    const slot = render([thread("a", { isUnread: true })]);

    expect(titles(slot, "Unread")).toEqual(["a"]);
  });
});

/** The row of one thread, without the rows of any expanded children. */
function row(slot: Slot, id: string) {
  const title = [
    ...slot.container.querySelectorAll("[data-thread-title]"),
  ].find((node) => node.textContent === id);
  if (!title) throw new Error(`No row for ${id}`);
  return title.closest("a")!;
}

const toggle = (slot: Slot, id: string) =>
  slot.getByRole("button", { name: `Child threads of ${id}` });

describe("failed", () => {
  // bb reports "unread-error" for root threads only: a failed child says "none".
  const failed = (id: string, over: Partial<PluginSidebarThread> = {}) =>
    thread(id, { status: "error", ...over });

  const openRecent = (slot: Slot) =>
    fireEvent.click(slot.getByRole("button", { name: /^Recent/ }));

  const dismiss = (slot: Slot, id: string) =>
    fireEvent.click(slot.getByRole("button", { name: `Dismiss ${id}` }));

  it("keeps a read failed child in Failed, dimmed", () => {
    const slot = render([
      thread("boss", { isUnread: true }),
      failed("kid-new", { parentThreadId: "boss", isUnread: true }),
      failed("kid-seen", { parentThreadId: "boss" }),
    ]);

    expect(titles(slot, "Failed")).toEqual(["kid-new", "kid-seen"]);
    expect(row(slot, "kid-seen").textContent).toContain("in: boss");
    expect(row(slot, "kid-seen").className).toContain("opacity-60");
    expect(row(slot, "kid-new").className).not.toContain("opacity-60");
  });

  it("counts failed children on the parent row", () => {
    const slot = render([
      thread("boss", { isUnread: true }),
      failed("k1", { parentThreadId: "boss" }),
      failed("k2", { parentThreadId: "boss" }),
    ]);

    expect(row(slot, "boss").textContent).toContain("✕2");
  });

  it("moves a dismissed failure to Recent on every device", async () => {
    const server = await startServer();
    const threads = [failed("boom"), failed("other")];
    const laptop = render(threads, { server });

    dismiss(laptop, "boom");
    await waitFor(() => expect(titles(laptop, "Failed")).toEqual(["other"]));
    openRecent(laptop);
    expect(titles(laptop, "Recent")).toEqual(["boom"]);
    expect(laptop.inspection.navigateCalls).toEqual([]);
    await waitFor(() => expect(server.harness.realtimeSignals).toHaveLength(1));

    laptop.lifecycle.unmount();
    localStorage.clear();
    const phone = render(threads, { server });
    await waitFor(() => expect(titles(phone, "Failed")).toEqual(["other"]));
  });

  it("refreshes an open list when another device dismisses", async () => {
    const server = await startServer();
    const slot = render([failed("boom")], { server });
    await server.harness.callRpc("dismiss", {
      threadId: "boom",
      failedAt: NOW,
    });

    await slot.behavior.emitRealtime("dismissals", null);

    await waitFor(() => expect(titles(slot, "Failed")).toEqual([]));
  });

  it("shows a thread again when it fails after being dismissed", async () => {
    const server = await startServer();
    await server.harness.callRpc("dismiss", {
      threadId: "boom",
      failedAt: NOW - 1,
    });
    await server.harness.callRpc("dismiss", {
      threadId: "quiet",
      failedAt: NOW,
    });

    const slot = render([failed("boom"), failed("quiet")], { server });

    await waitFor(() => expect(titles(slot, "Failed")).toEqual(["boom"]));
  });

  it("lets failures older than 7 days fall to Recent", () => {
    const slot = render([
      failed("fresh", { latestAttentionAt: NOW - 6 * DAY }),
      failed("stale", { latestAttentionAt: NOW - 8 * DAY, isUnread: true }),
    ]);

    expect(titles(slot, "Failed")).toEqual(["fresh"]);
    openRecent(slot);
    expect(titles(slot, "Recent")).toEqual(["stale"]);
  });

  // A send that fails does not move latestAttentionAt, which can be old.
  it("keeps a new queued-send failure on a long-idle thread", () => {
    const slot = render([
      thread("stuck", {
        queuedWork: "failed",
        latestAttentionAt: NOW - 30 * DAY,
      }),
    ]);

    expect(titles(slot, "Failed")).toEqual(["stuck"]);
  });

  it("brings the failure back when saving the dismissal fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const slot = render([failed("boom")], {
      server: {
        harness: null as never,
        rpc: {
          dismissals: async () => ({}),
          dismiss: async () => {
            throw new Error("offline");
          },
        },
      },
    });

    dismiss(slot, "boom");

    await waitFor(() => expect(titles(slot, "Failed")).toEqual(["boom"]));
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("offers Dismiss on failed rows only", () => {
    const slot = render([thread("fine", { isUnread: true })]);

    expect(slot.queryByRole("button", { name: /^Dismiss/ })).toBeNull();
  });
});

describe("parents and children", () => {
  const child = (id: string, over: Partial<PluginSidebarThread> = {}) =>
    thread(id, { parentThreadId: "boss", ...over });

  it("gives a child its own row only when it needs me, naming the parent", () => {
    const slot = render([
      thread("boss", { isUnread: true, displayTitle: "boss" }),
      child("asks", { hasPendingInteraction: true }),
      child("broke", { queuedWork: "failed" }),
      child("done", { isUnread: true }),
      child("busy", { status: "active" }),
      child("seen"),
    ]);

    expect(titles(slot, "Needs you")).toEqual(["asks"]);
    expect(titles(slot, "Failed")).toEqual(["broke"]);
    expect(titles(slot, "Unread")).toEqual(["boss"]);
    expect(titles(slot, "Working")).toEqual([]);
    expect(row(slot, "asks").textContent).toContain("in: boss");
    expect(row(slot, "broke").textContent).toContain("in: boss");
    expect(slot.queryByRole("region", { name: "Recent" })).toBeNull();
  });

  it("rolls running and unread descendants into the parent's counts", () => {
    const slot = render([
      thread("boss", { isUnread: true }),
      child("r1", { status: "active" }),
      child("r2", { status: "active" }),
      child("u1", { isUnread: true }),
      thread("grandkid", { parentThreadId: "u1", status: "active" }),
      thread("quiet", { isUnread: true }),
      thread("q-kid", { parentThreadId: "quiet" }),
    ]);

    expect(row(slot, "boss").textContent).toContain("◌3");
    expect(row(slot, "boss").textContent).toContain("✓1");
    expect(row(slot, "quiet").textContent).not.toMatch(/[◌✓]/);
  });

  it("expands children beneath the parent and remembers it", () => {
    const threads = [
      thread("boss", { isUnread: true }),
      child("done", { isUnread: true, latestAttentionAt: 3 }),
      child("busy", { status: "active", latestAttentionAt: 2 }),
      child("asks", { hasPendingInteraction: true }),
      thread("loner", { isUnread: true, latestAttentionAt: 0 }),
    ];
    const first = render(threads);

    expect(titles(first, "Unread")).toEqual(["boss", "loner"]);
    expect(toggle(first, "boss").getAttribute("aria-expanded")).toBe("false");
    expect(
      first.queryByRole("button", { name: "Child threads of loner" }),
    ).toBeNull();

    fireEvent.click(toggle(first, "boss"));
    expect(titles(first, "Unread")).toEqual(["boss", "done", "busy", "loner"]);
    expect(row(first, "done").textContent).not.toContain("in:");
    expect(first.inspection.navigateCalls).toEqual([]);

    first.lifecycle.unmount();
    const second = render(threads);
    expect(titles(second, "Unread")).toEqual(["boss", "done", "busy", "loner"]);
    fireEvent.click(toggle(second, "boss"));
    expect(titles(second, "Unread")).toEqual(["boss", "loner"]);
  });

  it("shows a child whose parent is not in the list as a top-level row", () => {
    const slot = render([
      thread("stray", { parentThreadId: "deleted", isUnread: true }),
      thread("archived-boss", { isArchived: true }),
      thread("widow", { parentThreadId: "archived-boss", isUnread: true }),
      thread("hidden-boss", { isHidden: true }),
      thread("ward", {
        parentThreadId: "hidden-boss",
        hasPendingInteraction: true,
      }),
    ]);

    expect(titles(slot, "Unread")).toEqual(["stray", "widow"]);
    expect(titles(slot, "Needs you")).toEqual(["ward"]);
    expect(row(slot, "ward").textContent).not.toContain("in:");
  });
});

describe("a parent with running children", () => {
  const running = (id: string, parentThreadId: string) =>
    thread(id, { parentThreadId, status: "active" });

  it("is working, though idle and read itself", () => {
    const slot = render([thread("boss"), running("kid", "boss")]);

    expect(titles(slot, "Working")).toEqual(["boss"]);
    expect(slot.queryByRole("region", { name: "Recent" })).toBeNull();
  });

  it("stays in Unread while it is unread, counting what runs", () => {
    const slot = render([
      thread("boss", { isUnread: true }),
      running("kid", "boss"),
    ]);

    expect(titles(slot, "Unread")).toEqual(["boss"]);
    expect(titles(slot, "Working")).toEqual([]);
    expect(row(slot, "boss").textContent).toContain("◌1");
  });

  it("is working however deep the running thread is", () => {
    const slot = render([
      thread("boss"),
      thread("lead", { parentThreadId: "boss" }),
      running("worker", "lead"),
    ]);

    expect(titles(slot, "Working")).toEqual(["boss"]);
    // The idle thread in between is not counted as running.
    expect(row(slot, "boss").textContent).toContain("◌1");
  });

  it("is working while the project filter hides the child", () => {
    const slot = render([
      thread("boss"),
      thread("kid", {
        parentThreadId: "boss",
        projectId: "p2",
        status: "active",
      }),
    ]);

    fireEvent.change(slot.getByRole("combobox", { name: "Project" }), {
      target: { value: "p1" },
    });

    expect(titles(slot, "Working")).toEqual(["boss"]);
  });

  it("still goes to Needs you or Failed when it asks or fails", () => {
    const slot = render([
      thread("asks", { hasPendingInteraction: true }),
      running("k1", "asks"),
      thread("broke", { status: "error" }),
      running("k2", "broke"),
    ]);

    expect(titles(slot, "Needs you")).toEqual(["asks"]);
    expect(titles(slot, "Failed")).toEqual(["broke"]);
  });
});

describe("search", () => {
  const box = (slot: Slot) =>
    slot.getByRole("textbox", { name: "Search threads" }) as HTMLInputElement;
  const type = (slot: Slot, value: string) =>
    fireEvent.change(box(slot), { target: { value } });
  const searches = (slot: Slot) =>
    slot.inspection.sdkCalls.filter(
      ({ method }) => method === "threads.search",
    );
  const messages = (slot: Slot) =>
    slot.queryByRole("region", { name: "In messages" });
  /** The thread ids listed under "In messages". */
  const matched = (slot: Slot) =>
    [...(messages(slot)?.querySelectorAll("[data-thread-title]") ?? [])].map(
      (node) => node.textContent,
    );
  /** Resolves once the search for what was typed has answered. */
  const answered = (slot: Slot) =>
    waitFor(() => {
      expect(searches(slot).length).toBeGreaterThan(0);
      expect(slot.queryByText("Searching messages…")).toBeNull();
    });

  it("filters titles as you type, across groups, hiding empty ones", () => {
    const slot = render([
      thread("ask Login", { hasPendingInteraction: true }),
      thread("fresh", { isUnread: true }),
      thread("old login"),
    ]);

    type(slot, "  LOGIN ");

    expect(titles(slot, "Needs you")).toEqual(["ask Login"]);
    expect(slot.queryByRole("region", { name: "Unread" })).toBeNull();
    // Recent is collapsed by default, but a match must not hide there.
    expect(titles(slot, "Recent")).toEqual(["old login"]);
    expect(slot.queryByText("Nothing needs you")).toBeNull();
  });

  it("finds a pinned thread in Pinned, not in its state's group", () => {
    const slot = render([
      thread("alpha", { isPinned: true, pinnedAt: 1, isUnread: true }),
      thread("beta", { isUnread: true }),
    ]);

    type(slot, "alp");

    expect(titles(slot, "Pinned")).toEqual(["alpha"]);
    expect(slot.queryByRole("region", { name: "Unread" })).toBeNull();
  });

  it("lists a matching child that was rolled into its parent", () => {
    const slot = render([
      thread("boss", { isUnread: true }),
      thread("needle kid", { parentThreadId: "boss", isUnread: true }),
    ]);

    type(slot, "needle");

    expect(titles(slot, "Unread")).toEqual(["needle kid"]);
    expect(row(slot, "needle kid").textContent).toContain("in: boss");
  });

  it("respects the project filter", async () => {
    const slot = render(
      [
        thread("needle a", { isUnread: true }),
        thread("needle b", { isUnread: true, projectId: "p2" }),
      ],
      {
        search: async () =>
          found(hit("deep-a"), hit("deep-b", undefined, { projectId: "p2" })),
      },
    );

    fireEvent.change(slot.getByRole("combobox", { name: "Project" }), {
      target: { value: "p2" },
    });
    type(slot, "needle");
    await answered(slot);

    expect(titles(slot, "Unread")).toEqual(["needle b"]);
    expect(matched(slot)).toEqual(["deep-b"]);
  });

  it("searches messages once, after typing pauses", async () => {
    const slot = render([thread("t1")]);

    type(slot, "ne");
    // Shorter than the debounce, like the gap between two keystrokes.
    await new Promise((resolve) => setTimeout(resolve, 100));
    type(slot, "needle");
    expect(searches(slot)).toHaveLength(0);
    await answered(slot);

    expect(searches(slot).map(({ args }) => args)).toMatchObject([
      [{ query: "needle", limitPerGroup: "50" }],
    ]);
  });

  it("does not ask bb to search a single character", async () => {
    const slot = render([thread("t1")]);

    type(slot, "n");
    await new Promise((resolve) => setTimeout(resolve, 450));

    expect(searches(slot)).toHaveLength(0);
    expect(messages(slot)).toBeNull();
  });

  it("shows one line of the matching message", async () => {
    const slot = render([], {
      search: async () =>
        found(hit("deep", `${"filler ".repeat(30)}the\n\nneedle is here`)),
    });

    type(slot, "needle");
    await answered(slot);

    const snippet = slot.getByText(/needle is here/);
    expect(snippet.className).toContain("truncate");
    // Cut so that the match is in sight in a narrow sidebar.
    expect(snippet.textContent!.indexOf("needle")).toBeLessThan(30);
    expect(snippet.textContent).not.toContain("\n");
  });

  it("leaves out title matches, and threads not matched in a message", async () => {
    const slot = render([thread("needle title", { isUnread: true })], {
      search: async () =>
        found(
          hit("needle title"),
          hit("only-title", "needle", {}, "title"),
          hit("secret", undefined, { visibility: "hidden" }),
          hit("deep"),
        ),
    });

    type(slot, "needle");
    await answered(slot);

    expect(matched(slot)).toEqual(["deep"]);
  });

  it("lists at most 20 message matches", async () => {
    const slot = render([], {
      search: async () =>
        found(...Array.from({ length: 30 }, (_, i) => hit(`m${i}`))),
    });

    type(slot, "needle");
    await answered(slot);

    expect(matched(slot)).toHaveLength(20);
  });

  it("ignores an answer to what is no longer typed", async () => {
    const answers = new Map<string, (value: unknown) => void>();
    const slot = render([], {
      search: ({ query }) =>
        new Promise((resolve) => answers.set(query, resolve)),
    });

    type(slot, "first");
    await waitFor(() => expect(answers.has("first")).toBe(true));
    type(slot, "second");
    await waitFor(() => expect(answers.has("second")).toBe(true));
    await act(async () => answers.get("second")!(found(hit("right"))));
    await act(async () => answers.get("first")!(found(hit("wrong"))));

    expect(matched(slot)).toEqual(["right"]);
  });

  it("says when message search fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const slot = render([thread("needle", { isUnread: true })], {
      search: async () => {
        throw new Error("offline");
      },
    });

    type(slot, "needle");

    await waitFor(() => slot.getByText("Could not search messages."));
    expect(titles(slot, "Unread")).toEqual(["needle"]);
    log.mockRestore();
  });

  it("says when nothing matches", async () => {
    const slot = render([thread("t1")]);

    type(slot, "needle");
    await waitFor(() => slot.getByText("No matches"));

    expect(messages(slot)).toBeNull();
  });

  it("opens a message match and closes the sidebar", async () => {
    const onNavigate = vi.fn();
    const slot = render([], {
      onNavigate,
      search: async () => found(hit("deep")),
    });

    type(slot, "needle");
    await answered(slot);
    fireEvent.click(slot.getByRole("button", { name: /deep says needle/ }));

    expect(slot.inspection.navigateCalls).toMatchObject([
      { method: "toThread", threadId: "deep" },
    ]);
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it.each(["Escape", "the clear button"])("resets with %s", async (way) => {
    const slot = render([thread("fresh", { isUnread: true }), thread("old")], {
      search: async () => found(hit("deep")),
    });
    expect(slot.queryByRole("button", { name: "Clear search" })).toBeNull();
    type(slot, "needle");
    await answered(slot);

    if (way === "Escape") fireEvent.keyDown(box(slot), { key: "Escape" });
    else fireEvent.click(slot.getByRole("button", { name: "Clear search" }));

    expect(box(slot).value).toBe("");
    expect(messages(slot)).toBeNull();
    expect(titles(slot, "Unread")).toEqual(["fresh"]);
    // Recent is collapsed again.
    expect(titles(slot, "Recent")).toEqual([]);
  });
});

/** The hue of an "rgb(r, g, b)" colour, or null for a grey. */
function hueOf(colour: string) {
  const [r, g, b] = colour.match(/\d+/g)!.map(Number) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range < 40) return null;
  const sector =
    max === r
      ? (g - b) / range
      : max === g
        ? (b - r) / range + 2
        : (r - g) / range + 4;
  return (sector * 60 + 360) % 360;
}

describe("project tag", () => {
  const dot = (slot: Slot, id: string) =>
    row(slot, id).querySelector<HTMLElement>("[data-project-dot]")!;

  it("shows a colored dot and 3 letters, with the full name in the tooltip", () => {
    const slot = render([
      thread("a", { isUnread: true }),
      thread("a2", { isUnread: true }),
      thread("b", { isUnread: true, projectId: "p2" }),
    ]);

    expect(row(slot, "a").textContent).toContain("Alp");
    expect(row(slot, "a").textContent).not.toContain("Alpha");
    expect(row(slot, "a").getAttribute("title")).toContain("Alpha");
    expect(dot(slot, "a").style.backgroundColor).toBe(
      dot(slot, "a2").style.backgroundColor,
    );
    expect(dot(slot, "a").style.backgroundColor).not.toBe(
      dot(slot, "b").style.backgroundColor,
    );
  });

  it("gives up to 8 projects clearly different colours", () => {
    // Ids picked at random: hashing alone puts several on the same colour.
    const many = Array.from({ length: 8 }, (_, i) => ({
      ...projects[0]!,
      id: `proj_${(i * 7919).toString(36)}x`,
      name: `P${i}`,
    }));
    const slot = render(
      many.map(({ id }) => thread(id, { projectId: id, isUnread: true })),
      { projects: many },
    );

    const colours = many.map(({ id }) => dot(slot, id).style.backgroundColor);
    expect(new Set(colours).size).toBe(8);
    // A fixed palette: no two are neighbouring shades of one hue.
    const hues = colours.map(hueOf).filter((hue) => hue !== null);
    for (const [i, a] of hues.entries())
      for (const b of hues.slice(i + 1))
        expect(
          Math.min(Math.abs(a - b), 360 - Math.abs(a - b)),
        ).toBeGreaterThan(30);
  });

  it("keeps a few projects well apart, not on neighbouring colours", () => {
    for (let set = 0; set < 40; set++) {
      const few = [0, 1, 2].map((i) => ({
        ...projects[0]!,
        id: `proj_${set}_${i}`,
        name: `P${i}`,
      }));
      const slot = render(
        few.map(({ id }) => thread(id, { projectId: id, isUnread: true })),
        { projects: few },
      );
      const hues = few
        .map(({ id }) => hueOf(dot(slot, id).style.backgroundColor))
        .filter((hue) => hue !== null);
      for (const [i, a] of hues.entries())
        for (const b of hues.slice(i + 1))
          expect(
            Math.min(Math.abs(a - b), 360 - Math.abs(a - b)),
          ).toBeGreaterThan(75);
      slot.lifecycle.unmount();
    }
  });

  it("hides the tag when one project is selected", () => {
    const slot = render([thread("a", { isUnread: true })]);
    expect(row(slot, "a").textContent).toContain("Alp");

    fireEvent.change(slot.getByRole("combobox", { name: "Project" }), {
      target: { value: "p1" },
    });

    expect(row(slot, "a").textContent).not.toContain("Alp");
    expect(dot(slot, "a")).toBeNull();
    expect(row(slot, "a").getAttribute("title")).toContain("Alpha");
  });
});

describe("group headers", () => {
  const threads = [
    thread("ask", { hasPendingInteraction: true }),
    thread("boom", { queuedWork: "failed" }),
    thread("new", { isUnread: true }),
    thread("busy", { status: "active" }),
    thread("old"),
  ];
  const header = (slot: Slot, label: string) =>
    slot.getByRole("button", { name: new RegExp(`^${label} \\d`) });

  it("collapses and reopens any group, remembering the choice", () => {
    const first = render(threads);
    for (const label of ["Needs you", "Failed", "Unread", "Working"])
      expect(header(first, label).getAttribute("aria-expanded")).toBe("true");
    expect(header(first, "Recent").getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(header(first, "Needs you"));
    fireEvent.click(header(first, "Recent"));
    expect(titles(first, "Needs you")).toEqual([]);
    expect(titles(first, "Recent")).toEqual(["old"]);

    first.lifecycle.unmount();
    const second = render(threads);
    expect(titles(second, "Needs you")).toEqual([]);
    expect(titles(second, "Recent")).toEqual(["old"]);
    fireEvent.click(header(second, "Needs you"));
    expect(titles(second, "Needs you")).toEqual(["ask"]);
  });

  it("keeps the count visible while collapsed", () => {
    const slot = render([
      thread("u1", { isUnread: true }),
      thread("u2", { isUnread: true }),
    ]);

    fireEvent.click(header(slot, "Unread"));

    expect(titles(slot, "Unread")).toEqual([]);
    expect(header(slot, "Unread").textContent).toContain("Unread 2");
  });

  it("ignores saved view state it cannot read", () => {
    localStorage.setItem("bb-plugin-inbox:groups", "{not json");
    localStorage.setItem("bb-plugin-inbox:expanded", "42");
    const slot = render([thread("new", { isUnread: true })]);

    expect(titles(slot, "Unread")).toEqual(["new"]);
  });
});

describe("the open thread", () => {
  /** Renders a list whose threads and open thread can change afterwards. */
  function live(
    initial: PluginSidebarThread[],
    activeThreadId: string | null = null,
  ) {
    const threads = [...initial];
    const slot = render(threads, { activeThreadId });
    return Object.assign(slot, {
      show(activeThreadId: string | null, next = [...threads]) {
        threads.splice(0, threads.length, ...next);
        slot.lifecycle.rerender(
          createElement(app.threadLists[0]!.component, {
            activeThreadId,
            activeProjectId: null,
            isCompactViewport: false,
            onNavigate: () => {},
            searchQuery: "",
          }),
        );
      },
    });
  }

  const header = (slot: Slot, label: string) =>
    slot.getByRole("button", { name: new RegExp(`^${label} \\d`) });

  const unread = (id: string, at: number, isUnread = true) =>
    thread(id, { isUnread, latestAttentionAt: NOW - at });

  it("keeps its group and position after being read, until another opens", () => {
    const slot = live([unread("a", 1), unread("b", 2), unread("c", 3)]);
    slot.show("b");

    // Reading it, and new output arriving, must not move it.
    slot.show("b", [unread("a", 1), unread("b", 2, false), unread("c", 3)]);
    expect(titles(slot, "Unread")).toEqual(["a", "b", "c"]);
    slot.show("b", [unread("a", 1), unread("b", 0, false), unread("c", 3)]);
    expect(titles(slot, "Unread")).toEqual(["a", "b", "c"]);
    expect(row(slot, "b").getAttribute("aria-current")).toBe("page");

    slot.show("c");
    expect(titles(slot, "Unread")).toEqual(["a", "c"]);
    fireEvent.click(header(slot, "Recent"));
    expect(titles(slot, "Recent")).toEqual(["b"]);
  });

  it("keeps an open pin in Pinned, until it is unpinned", () => {
    const pin = thread("pin", { isPinned: true, pinnedAt: 1, isUnread: true });
    const slot = live([pin, unread("a", 1)]);
    slot.show("pin");

    slot.show("pin", [{ ...pin, isUnread: false }, unread("a", 1)]);
    expect(titles(slot, "Pinned")).toEqual(["pin"]);

    slot.show("pin", [
      { ...pin, isPinned: false, pinnedAt: null, isUnread: false },
      unread("a", 1),
    ]);
    expect(titles(slot, "Pinned")).toEqual([]);
  });

  it("keeps an open child on its own row after it stops needing me", () => {
    const boss = thread("boss", { isUnread: true });
    const kid = (over: Partial<PluginSidebarThread>) =>
      thread("kid", { parentThreadId: "boss", ...over });
    const slot = live([boss, kid({ hasPendingInteraction: true })]);
    slot.show("kid");

    slot.show("kid", [boss, kid({})]);
    expect(titles(slot, "Needs you")).toEqual(["kid"]);
    expect(row(slot, "kid").textContent).toContain("in: boss");

    slot.show("boss");
    expect(titles(slot, "Needs you")).toEqual([]);
    expect(titles(slot, "Unread")).toEqual(["boss"]);
  });

  it("opens the parent for a child, and keeps the parent put meanwhile", () => {
    const boss = (isUnread: boolean) => thread("boss", { isUnread });
    const kid = thread("kid", { parentThreadId: "boss", isUnread: true });
    const slot = live([boss(true), kid]);

    slot.show("kid");
    expect(titles(slot, "Unread")).toEqual(["boss", "kid"]);
    // Both get read: without a hold the parent would drop into closed Recent.
    slot.show("kid", [boss(false), { ...kid, isUnread: false }]);
    expect(titles(slot, "Unread")).toEqual(["boss", "kid"]);

    slot.show(null);
    expect(titles(slot, "Unread")).toEqual([]);
  });

  it("opens a collapsed group for it, and closes it again afterwards", () => {
    const threads = [thread("old"), thread("new", { isUnread: true })];
    const slot = live(threads);
    expect(titles(slot, "Recent")).toEqual([]);

    slot.show("old");
    expect(titles(slot, "Recent")).toEqual(["old"]);

    slot.show("new");
    expect(titles(slot, "Recent")).toEqual([]);
  });

  it("still lets me collapse the group holding the open thread", () => {
    const slot = live([thread("old")], "old");

    fireEvent.click(header(slot, "Recent"));
    expect(titles(slot, "Recent")).toEqual([]);
    fireEvent.click(header(slot, "Recent"));
    expect(titles(slot, "Recent")).toEqual(["old"]);
  });

  it("shows enough of Recent to include it", () => {
    const slot = live(
      Array.from({ length: 30 }, (_, i) =>
        thread(`r${i}`, { latestAttentionAt: NOW - i }),
      ),
      "r27",
    );

    expect(titles(slot, "Recent")).toHaveLength(28);
  });

  it("scrolls it into view once its row is there", () => {
    const scrolled: (string | null)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent);
    };
    try {
      const slot = live([thread("old"), thread("older")]);
      expect(scrolled).toEqual([]);

      slot.show("older");

      expect(scrolled).toHaveLength(1);
      expect(scrolled[0]).toContain("older");
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  // The list can render before the server has said what was dismissed.
  it("finds an already dismissed thread opened from a link", async () => {
    const server = await startServer();
    await server.harness.callRpc("dismiss", {
      threadId: "boom",
      failedAt: NOW,
    });

    const slot = render([thread("boom", { status: "error" })], {
      server,
      activeThreadId: "boom",
    });

    await waitFor(() => expect(titles(slot, "Recent")).toEqual(["boom"]));
  });

  it("still moves to Recent when I dismiss it", async () => {
    const slot = live([thread("boom", { status: "error" })], "boom");

    fireEvent.click(slot.getByRole("button", { name: "Dismiss boom" }));

    await waitFor(() => expect(titles(slot, "Failed")).toEqual([]));
  });
});

describe("rows", () => {
  it("opens the thread in bb's main pane and closes the drawer", () => {
    const onNavigate = vi.fn();
    const slot = render([thread("t1", { isUnread: true })], { onNavigate });

    fireEvent.click(slot.getByRole("link", { name: /t1/ }));

    expect(slot.inspection.navigateCalls).toMatchObject([
      { method: "toThread", threadId: "t1" },
    ]);
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it("leaves modified clicks to the browser", () => {
    const onNavigate = vi.fn();
    const slot = render([thread("t1", { isUnread: true })], { onNavigate });

    fireEvent.click(slot.getByRole("link", { name: /t1/ }), { metaKey: true });

    expect(slot.inspection.navigateCalls).toEqual([]);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("marks the active thread, and shows project name and age", () => {
    const slot = render(
      [
        thread("t1", {
          isUnread: true,
          latestAttentionAt: Date.now() - 3 * 3_600_000,
        }),
      ],
      { activeThreadId: "t1" },
    );

    const link = slot.getByRole("link", { name: /t1/ });
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.getAttribute("title")).toContain("Alpha");
    expect(link.textContent).toContain("3h");
  });

  it("offers bb's thread menu on every row", () => {
    const slot = render([thread("t1", { isUnread: true })]);

    expect(slot.getByRole("button", { name: "Actions for t1" })).toBeTruthy();
  });

  it("marks one thread or all unread threads read", async () => {
    const markRead = vi.fn(async () => ({}));
    const slot = render(
      [
        thread("u1", { isUnread: true, latestAttentionAt: NOW + 1 }),
        thread("u2", { isUnread: true }),
        thread("failed", { isUnread: true, indicator: "unread-error" }),
      ],
      { markRead },
    );

    fireEvent.click(slot.getByRole("button", { name: "Mark u1 read" }));
    expect(markRead.mock.calls).toEqual([[{ threadId: "u1" }]]);
    expect(slot.inspection.navigateCalls).toEqual([]);

    markRead.mockClear();
    fireEvent.click(slot.getByRole("button", { name: "Mark all read" }));
    expect(markRead.mock.calls).toEqual([
      [{ threadId: "u1" }],
      [{ threadId: "u2" }],
    ]);
  });
});

describe("loading", () => {
  it.each([
    ["loading", "Loading threads…"],
    ["error", "Could not load threads."],
  ] as const)("says so while the list is %s", (status, message) => {
    const slot = renderSlot(
      app.threadLists[0]!,
      {
        activeThreadId: null,
        activeProjectId: null,
        isCompactViewport: false,
        onNavigate: () => {},
        searchQuery: "",
      },
      { sidebarThreads: { status } },
    );

    slot.getByText(message);
    expect(slot.queryByText("Nothing needs you")).toBeNull();
  });
});
