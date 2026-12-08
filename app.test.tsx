// @vitest-environment jsdom
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const app = await loadPluginApp(() => import("./app"));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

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
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: 1,
    latestAttentionAt: 1,
    ...over,
  } satisfies PluginSidebarThread;
}

const projects = [
  { id: "p1", name: "Alpha", isPersonal: false, href: "/a", settingsHref: "/as" },
  { id: "p2", name: "Beta", isPersonal: false, href: "/b", settingsHref: "/bs" },
];

function render(
  threads: PluginSidebarThread[],
  options: {
    activeThreadId?: string | null;
    onNavigate?: () => void;
    markRead?: (args: { threadId: string }) => unknown;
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
      sidebarThreads: { threads, projects },
      sdk: {
        threads: {
          markRead: (options.markRead ?? (async () => ({}))) as never,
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

  // bb reports "unread-error" for root threads only: a failed child says "none".
  it("counts an unread errored child as failed, and a read one as recent", () => {
    const child = { parentThreadId: "x", status: "error" } as const;
    const slot = render([
      thread("kid-new", { ...child, isUnread: true }),
      thread("kid-seen", child),
    ]);

    expect(titles(slot, "Failed")).toEqual(["kid-new"]);
    expect(slot.queryByText("kid-seen")).toBeNull();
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
      thread("tie-low", { isUnread: true, latestAttentionAt: 20, updatedAt: 1 }),
      thread("tie-high", { isUnread: true, latestAttentionAt: 20, updatedAt: 2 }),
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
    const slot = render(
      Array.from({ length: 25 }, (_, i) => thread(`r${i}`)),
    );

    fireEvent.click(slot.getByRole("button", { name: /^Recent/ }));
    expect(titles(slot, "Recent")).toHaveLength(20);
    fireEvent.click(slot.getByRole("button", { name: "Show more" }));
    expect(titles(slot, "Recent")).toHaveLength(25);
    expect(slot.queryByRole("button", { name: "Show more" })).toBeNull();
  });
});

describe("filters", () => {
  const family = [
    thread("kid-ask", { parentThreadId: "x", hasPendingInteraction: true }),
    thread("kid-fail", { parentThreadId: "x", queuedWork: "failed" }),
    thread("kid-unread", { parentThreadId: "x", isUnread: true }),
    thread("root-unread", { isUnread: true }),
  ];

  it("shows children only when they need me, until the toggle is off", () => {
    const slot = render(family);

    expect(titles(slot, "Needs you")).toEqual(["kid-ask"]);
    expect(titles(slot, "Failed")).toEqual(["kid-fail"]);
    expect(titles(slot, "Unread")).toEqual(["root-unread"]);

    fireEvent.click(
      slot.getByRole("checkbox", {
        name: "Hide child threads unless they need me",
      }),
    );

    expect(titles(slot, "Unread")).toEqual(["kid-unread", "root-unread"]);
    within(slot.getByRole("region", { name: "Unread" })).getByText("↳");
  });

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
    expect(link.textContent).toContain("Alpha");
    expect(link.textContent).toContain("3h");
  });

  it("offers bb's thread menu on every row", () => {
    const slot = render([thread("t1", { isUnread: true })]);

    expect(
      slot.getByRole("button", { name: "Actions for t1" }),
    ).toBeTruthy();
  });

  it("marks one thread or all unread threads read", async () => {
    const markRead = vi.fn(async () => ({}));
    const slot = render(
      [
        thread("u1", { isUnread: true, latestAttentionAt: 2 }),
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
