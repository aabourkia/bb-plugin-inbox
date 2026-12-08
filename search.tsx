// Message search through bb. Titles are filtered locally, in groups.ts.
import { useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";

const DEBOUNCE_MS = 300;
/** bb rejects shorter queries and larger pages. */
const MIN_QUERY = 2;
const PAGE = "50";
const MAX_RESULTS = 20;

export interface MessageMatch {
  threadId: string;
  projectId: string;
  title: string;
  snippet: string;
}

/** One line of a message, starting close enough to the match to show it. */
function snippet(text: string, matchAt: number) {
  const from = matchAt > 24 ? `…${text.slice(matchAt - 16)}` : text;
  return from.replace(/\s+/g, " ");
}

type Sdk = ReturnType<typeof useSdk>;

/** Every thread bb found by what was said in it, best first. */
async function searchMessages(sdk: Sdk, query: string, signal: AbortSignal) {
  const { active } = await sdk.threads.search({
    query,
    limitPerGroup: PAGE,
    signal,
  });
  return active.results.flatMap(({ thread, matches }): MessageMatch[] => {
    // bb also reports matches on titles, which are not messages.
    const match = matches.find((m) => m.sourceKind.endsWith("_message"));
    if (!match || thread.visibility === "hidden") return [];
    if (thread.archivedAt !== null || thread.deletedAt !== null) return [];
    return [
      {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title ?? thread.titleFallback ?? "Untitled",
        snippet: snippet(match.text, match.highlightRanges[0]?.start ?? 0),
      },
    ];
  });
}

/**
 * The message matches for a query, once typing pauses. Null when the query is
 * too short to search.
 */
export function useMessageSearch(
  query: string,
  isListed: (match: MessageMatch) => boolean,
) {
  const sdk = useSdk();
  const [answer, setAnswer] = useState<{
    query: string;
    matches: MessageMatch[] | null;
  } | null>(null);
  useEffect(() => {
    if (query.length < MIN_QUERY) return;
    const abort = new AbortController();
    const settle = (matches: MessageMatch[] | null) => {
      // An answer to an older query must not replace a newer one.
      if (!abort.signal.aborted) setAnswer({ query, matches });
    };
    const timer = setTimeout(() => {
      searchMessages(sdk, query, abort.signal).then(settle, (error) => {
        if (!abort.signal.aborted) console.error(error);
        settle(null);
      });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);

  if (query.length < MIN_QUERY) return null;
  if (answer?.query !== query) return { status: "loading" } as const;
  if (!answer.matches) return { status: "error" } as const;
  return {
    status: "ready",
    matches: answer.matches.filter(isListed).slice(0, MAX_RESULTS),
  } as const;
}
