import {
  createMutation,
  createQuery,
  useQueryClient,
} from "@tanstack/solid-query";
import { createEffect, on, Show } from "solid-js";
import { Dialog } from "./Dialog";
import { truncate } from "./link-map-picker";
import { LoroApi, SyncError } from "./loro-api";
import { shareUrl } from "./shared-project";
import { MOD_LABEL } from "./ShortcutsSettings";
import { press } from "./press";

// One view-only link per project. The link only exists in Mindgrab Cloud, so
// sharing needs an account and cloud saving.
export function ShareDialog(props: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  // The signed-in account, if any.
  ownerId?: number;
  cloud: boolean;
  onOpenPreferences: () => void;
  // Starts sign-in; absent while signed in or while the account is checked.
  onSignIn?: () => void;
  onShared?: (enabled: boolean) => void;
  // The maps this map's ideas link to. Viewers see the ones without a share
  // link of their own as private.
  // `cloud`: whether the map is saved in Mindgrab Cloud here; one kept out
  // of it can't be shared at all, not merely not yet.
  linkedMaps?: { id: string; name: string; cloud?: boolean }[];
}) {
  let linkField: HTMLInputElement | undefined;
  let linkSwitch: HTMLButtonElement | undefined;
  let copyButton: HTMLButtonElement | undefined;
  const queryClient = useQueryClient();
  // The link is selected before the clipboard write, so it can always be
  // copied by hand, even when the browser denies or holds the write.
  const copy = createMutation(() => ({
    mutationKey: ["share-link", "copy"],
    mutationFn: async (value: string) => {
      linkField?.focus();
      linkField?.select();
      await navigator.clipboard.writeText(value);
    },
  }));
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (open) copy.reset();
      },
    ),
  );
  const api = () =>
    new LoroApi(undefined, undefined, props.ownerId, queryClient);
  const key = () => ["share-link", props.ownerId ?? null, props.projectId];
  const available = () => !!props.ownerId && props.cloud;
  const link = createQuery(() => ({
    queryKey: key(),
    enabled: props.open && available(),
    queryFn: ({ signal }) => api().shareLink(props.projectId, signal),
    retry: false,
    gcTime: 0,
  }));
  const toggle = createMutation(() => ({
    mutationKey: ["share-link", "set", props.projectId],
    mutationFn: (enabled: boolean) =>
      api().setShareLink(
        props.projectId,
        enabled,
        new AbortController().signal,
      ),
    onSuccess: (token, enabled) => {
      queryClient.setQueryData(key(), token);
      copy.reset();
      props.onShared?.(enabled);
    },
  }));
  // The linked maps' own links, read together. The map itself is shared by
  // the switch above.
  const linkedIds = () =>
    [
      ...new Set(
        (props.linkedMaps ?? [])
          .map((map) => map.id)
          .filter((id) => id !== props.projectId),
      ),
    ].sort();
  const linkedKey = () =>
    ["share-links", props.ownerId ?? null, linkedIds()] as const;
  const linkedLinks = createQuery(() => ({
    queryKey: linkedKey(),
    enabled: props.open && available() && linkedIds().length > 0,
    queryFn: ({ queryKey: [, , ids], signal }) => api().shareLinks(ids, signal),
    // A map made moments ago reaches the cloud on the next sync, and can be
    // shared from here once it has.
    refetchInterval: (query) =>
      query.state.data &&
      query.state.data.size < linkedIds().length &&
      props.open
        ? 10_000
        : false,
    retry: false,
    gcTime: 0,
  }));
  // Linked maps without a link: this account's maps in the cloud can be
  // shared from here; the others are not this account's cloud maps (not
  // saved there yet, or another account's).
  const unshared = () => {
    const links = held(linkedLinks);
    if (!links)
      return {
        shareable: [],
        elsewhere: 0,
        names: [],
        kept: [] as string[],
        pending: [] as string[],
      };
    const missing = linkedIds().filter((id) => !links.get(id));
    const maps = new Map((props.linkedMaps ?? []).map((map) => [map.id, map]));
    const named = (ids: string[]) =>
      ids
        .map((id) => maps.get(id)?.name ?? "")
        .sort((a, b) => a.localeCompare(b));
    // Not in the account's cloud: kept out of it, or not there yet.
    const absent = missing.filter((id) => !links.has(id));
    return {
      shareable: missing.filter((id) => links.has(id)),
      elsewhere: absent.length,
      names: named(missing),
      kept: named(absent.filter((id) => maps.get(id)?.cloud === false)),
      pending: named(absent.filter((id) => maps.get(id)?.cloud !== false)),
    };
  };
  const privateCount = () => unshared().shareable.length + unshared().elsewhere;
  const shareLinked = createMutation(() => ({
    mutationKey: ["share-link", "linked", props.projectId],
    // Every request settles before the list is read again, so a map shared
    // while another failed is not still shown as private. The account and
    // the linked maps are the ones it began with, whatever changes meanwhile.
    mutationFn: async (ids: string[]) => {
      const owner = props.ownerId ?? null;
      const client = api();
      const scope = linkedKey();
      try {
        const results = await Promise.allSettled(
          ids.map(async (id) => {
            const token = await client.setShareLink(
              id,
              true,
              new AbortController().signal,
            );
            queryClient.setQueryData(["share-link", owner, id], token);
          }),
        );
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
      } finally {
        await queryClient.invalidateQueries({ queryKey: scope });
      }
    },
  }));
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (open) shareLinked.reset();
      },
    ),
  );
  const token = () => held(link) ?? undefined;
  const url = () => {
    const value = token();
    return value ? shareUrl(value) : "";
  };
  const busy = () => link.isFetching || toggle.isPending;
  const error = () => {
    const failure = toggle.error ?? link.error;
    if (!failure) return "";
    if (failure instanceof SyncError && failure.kind === "auth")
      return "Sign in again to manage this link.";
    if (failure instanceof SyncError && failure.code === "project_not_found")
      return "This map hasn’t reached Mindgrab Cloud yet. Wait for the green save dot, then retry.";
    return "Could not reach Mindgrab Cloud. Retry in a moment.";
  };

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title="Share"
      closeLabel="Close sharing"
      variant="side"
    >
      <Show
        when={available()}
        fallback={
          <div class="my-6 text-sm leading-6 text-stone-600">
            <Show
              when={props.ownerId}
              fallback={
                <>
                  <p>
                    Sign in to share this map. Shared maps live in Mindgrab
                    Cloud.
                  </p>
                  <Show when={props.onSignIn}>
                    <button
                      type="button"
                      class="map-control outlined mt-2"
                      {...press(() => props.onSignIn?.())}
                    >
                      Sign in
                    </button>
                  </Show>
                </>
              }
            >
              <p>
                Turn on “Save in Mindgrab Cloud” to share this map. Shared maps
                live in Mindgrab Cloud.
              </p>
              <button
                type="button"
                class="map-control outlined mt-2"
                {...press(props.onOpenPreferences)}
              >
                Open preferences
              </button>
            </Show>
          </div>
        }
      >
        <div class="my-6 flex items-start justify-between gap-5">
          <div>
            <p id="share-link-label" class="font-medium">
              Anyone with the link can view
            </p>
            <p
              id="share-link-description"
              class="mt-1 text-sm leading-5 text-stone-500"
            >
              People who open the link see this map and its notes, and changes
              you make appear for them. They can’t edit it and don’t need an
              account.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!token()}
            aria-labelledby="share-link-label"
            aria-describedby="share-link-description"
            class="saving-switch"
            ref={linkSwitch}
            aria-disabled={busy() || link.isError}
            data-busy={busy() ? "" : undefined}
            {...press(() => {
              if (!busy() && !link.isError) toggle.mutate(!token());
            })}
          >
            {/* The switch shows its state; the words are for screen
                readers, which a visible label would only crowd. */}
            <span class="sr-only">{token() ? "On" : "Off"}</span>
          </button>
        </div>
        <Show when={url()}>
          <div class="flex items-center gap-2">
            <input
              ref={linkField}
              type="text"
              readOnly
              aria-label="Share link"
              class="search-field min-w-0 flex-1 rounded-md bg-stone-100 px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
              value={url()}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              ref={copyButton}
              type="button"
              class="primary-button compact shrink-0"
              {...press(() => copy.mutate(url()))}
            >
              {copy.isSuccess ? "Copied" : "Copy link"}
            </button>
          </div>
          <Show when={copy.isError}>
            <p role="status" class="mt-2 text-sm text-stone-600">
              Couldn’t copy automatically. The link is selected; press{" "}
              {MOD_LABEL}C to copy it.
            </p>
          </Show>
          <p class="mt-4 text-sm leading-6 text-stone-500">
            Turning the link off stops it working. Turning it on again creates a
            new link.
          </p>
          <Show when={linkedLinks.isError}>
            <div class="mt-4 rounded-md bg-stone-100 p-3 text-sm leading-6 text-stone-600">
              <p role="alert">
                Couldn’t check whether the maps this one links are shared.
              </p>
              <button
                type="button"
                class="map-control outlined mt-2"
                disabled={linkedLinks.isFetching}
                {...press(() => {
                  void linkedLinks.refetch();
                  // This button goes away once the check succeeds.
                  linkSwitch?.focus();
                })}
              >
                Retry
              </button>
            </div>
          </Show>
          <Show when={privateCount()}>
            {(count) => (
              <div class="mt-4 rounded-md bg-stone-100 p-3 text-sm leading-6 text-stone-600">
                <p>
                  This map links {count() === 1 ? "a map" : `${count()} maps`}{" "}
                  that {count() === 1 ? "isn’t" : "aren’t"} shared (
                  {quoteNames(unshared().names)}). Viewers will see{" "}
                  {count() === 1 ? "it" : "them"} as private.
                </p>
                <Show when={unshared().kept.length}>
                  {(kept) => (
                    <p class="mt-1">
                      {quoteNames(unshared().kept)}{" "}
                      {kept() === 1 ? "is" : "are"} kept out of Mindgrab Cloud,
                      so {kept() === 1 ? "it" : "they"} can’t be shared. To
                      share {kept() === 1 ? "it" : "them"}, turn on “Save in
                      Mindgrab Cloud” in {kept() === 1 ? "its" : "their"}{" "}
                      preferences.
                    </p>
                  )}
                </Show>
                <Show when={unshared().pending.length}>
                  {(pending) => (
                    <p class="mt-1">
                      {quoteNames(unshared().pending)}{" "}
                      {pending() === 1 ? "isn’t" : "aren’t"} in your account in
                      Mindgrab Cloud yet, so {pending() === 1 ? "it" : "they"}{" "}
                      can’t be shared from here. A map made moments ago gets
                      there within a minute.
                    </p>
                  )}
                </Show>
                <Show when={unshared().shareable.length}>
                  <button
                    type="button"
                    class="map-control outlined mt-2"
                    disabled={shareLinked.isPending || linkedLinks.isFetching}
                    {...press(() => {
                      shareLinked.mutate(unshared().shareable);
                      // This button disables itself and goes away once the
                      // maps are shared; the link is what comes next.
                      copyButton?.focus();
                    })}
                  >
                    {shareLinked.isPending
                      ? "Sharing…"
                      : unshared().shareable.length === privateCount()
                        ? privateCount() === 1
                          ? "Share it too"
                          : "Share them too"
                        : `Share the ${unshared().shareable.length} that can be shared`}
                  </button>
                </Show>
                <Show when={shareLinked.isError}>
                  <p role="alert" class="mt-2 text-bad">
                    Couldn’t share every linked map. Retry in a moment.
                  </p>
                </Show>
              </div>
            )}
          </Show>
        </Show>
        <p role="status" class="mt-4 text-sm text-stone-600">
          {toggle.isPending
            ? "Updating the link…"
            : link.isPending && link.isFetching
              ? "Checking the link…"
              : shareLinked.isPending
                ? "Sharing the linked maps…"
                : shareLinked.isSuccess
                  ? `Shared ${shareLinked.variables.length} linked ${
                      shareLinked.variables.length === 1 ? "map" : "maps"
                    }.`
                  : ""}
        </p>
        <Show when={error()}>
          <p role="alert" class="mt-3 text-sm text-bad">
            {error()}
          </p>
          <button
            type="button"
            class="map-control outlined mt-2"
            disabled={busy()}
            {...press(() => {
              toggle.reset();
              void link.refetch();
              // This button disables itself and then goes away.
              linkSwitch?.focus();
            })}
          >
            Retry
          </button>
        </Show>
      </Show>
    </Dialog>
  );
}

// A query's data, read only once it has some. Reading data a query lacks
// (disabled, loading, or failed before any arrived) ties the reader to it,
// and each later update of the query then suspends the route and detaches
// the canvas (see keepList in App). The dialog is mounted while closed.
function held<T>(query: {
  isPending: boolean;
  isLoadingError: boolean;
  data: T | undefined;
}) {
  return query.isPending || query.isLoadingError ? undefined : query.data;
}

// Names in a sentence, each in quotes: “A”, “B” and “C”.
const quoteNames = (names: readonly string[]) => listNames(names, 3, true);

// Up to three names, then how many more: “A, B, C and 2 more”.
export function listNames(names: readonly string[], shown = 3, quoted = false) {
  const labels = names.map((name) => {
    const label = truncate(name.trim(), 40) || "Untitled map";
    return quoted ? `“${label}”` : label;
  });
  // "and 1 more" would take the room of the one name it hides.
  if (labels.length <= shown + 1)
    return labels.length < 2
      ? (labels[0] ?? "")
      : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
  return `${labels.slice(0, shown).join(", ")} and ${labels.length - shown} more`;
}
