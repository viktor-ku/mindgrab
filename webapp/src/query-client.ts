import { focusManager, QueryClient } from "@tanstack/solid-query";
import type { MutationOptions, QueryKey } from "@tanstack/solid-query";

// Window focus and reachability events are refetch hints too: an online event
// can arrive while Query already considers the browser online. Queries opt in
// with `refetchOnWindowFocus`.
focusManager.setEventListener((onFocus) => {
  if (typeof window === "undefined") return;
  const hint = () => onFocus();
  const events = ["visibilitychange", "focus", "online"] as const;
  for (const name of events) window.addEventListener(name, hint);
  return () => {
    for (const name of events) window.removeEventListener(name, hint);
  };
});

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Local storage and shell inspection must work without a network.
        networkMode: "always",
        retry: false,
        refetchOnWindowFocus: false,
        gcTime: 60_000,
      },
      mutations: {
        networkMode: "always",
        // Retrying writes is an explicit user or CRDT protocol decision.
        retry: false,
        gcTime: 0,
      },
    },
  });
}

export const queryClient = createQueryClient();

// Retries before a saving query settles into a slow poll and focus refetch.
export const QUICK_RETRIES = 3;
// Backoff shared by the queries that keep saving until a save succeeds.
export const saveRetryDelay = (attempt: number) =>
  Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));

// Services outside Solid's component tree use the same mutation cache.
// A query's data, without suspending: solid-query's own `data` is a
// resource, and reading it while the query fetches (a retry, a poll, a
// refetch on focus) suspends the nearest Suspense boundary, which takes the
// page, and the focus in it, off the screen for a moment. Read the cache
// instead, tracked by the query result passed in.
export function cachedData<T>(
  result: { dataUpdatedAt: number },
  queryKey: QueryKey,
): T | undefined {
  void result.dataUpdatedAt;
  return queryClient.getQueryData<T>(queryKey);
}

export function executeMutation<TData, TVariables>(
  client: QueryClient,
  options: MutationOptions<TData, Error, TVariables>,
  variables: TVariables,
) {
  return client.getMutationCache().build(client, options).execute(variables);
}

export function catalogKey(catalog: string) {
  return ["local-projects", catalog] as const;
}

// A canceled account/project lifetime cannot share a request with its successor.
export async function fetchScopedQuery<T>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  read: (signal: AbortSignal) => Promise<T>,
) {
  signal.throwIfAborted();
  const cancel = () => void client.cancelQueries({ queryKey, exact: true });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await client.fetchQuery({
      queryKey,
      queryFn: ({ signal: querySignal }) =>
        read(AbortSignal.any([signal, querySignal])),
      staleTime: 0,
      gcTime: 0,
      structuralSharing: false,
    });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
