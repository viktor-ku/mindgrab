import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  Match,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { Dialog } from "./Dialog";
import { PlusIcon, SearchIcon } from "./icons";
import {
  choosable,
  clipName,
  type LinkMapChoice,
  type LinkMapMode,
  type LinkMapRow,
  linkMapRows,
  mapChoiceDetail,
} from "./link-map-picker";
import { MapThumb } from "./map-thumb";
import { press } from "./press";

export type { LinkMapChoice } from "./link-map-picker";

interface LinkMapPickerProps {
  open: boolean;
  // The filter it opens with, all selected: the idea's text.
  initialQuery: string;
  // Link (the default) or copy, as the menu item that opened it said.
  initialMode?: LinkMapMode;
  // The other maps, without the open one; undefined while they load.
  maps: LinkMapChoice[] | undefined;
  // The map the idea links to already, marked in the list.
  current?: string;
  // The open map's name. Typed, it lists that map as one that can't be chosen.
  openName?: string;
  // The picked map, with its name for the notice that says so.
  onLink: (id: string, name: string) => void;
  onCopy: (id: string) => void;
  // Makes a map with this name and links the idea to it.
  onCreate: (name: string) => void;
  onClose: () => void;
}

const MODES: { mode: LinkMapMode; label: string; detail: string }[] = [
  { mode: "link", label: "Link", detail: "Stays in sync" },
  { mode: "copy", label: "Copy its ideas", detail: "Yours to change" },
];

// Chooses the map an idea stands for: linked, so the idea follows that map,
// or copied in as the idea's children. Typing filters the maps by name; the
// arrows move through them and Enter takes the highlighted one.
export function LinkMapPicker(props: LinkMapPickerProps): JSX.Element {
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title="Choose a map"
      closeLabel="Close map picker"
      variant="center"
      size="small"
    >
      {/* Mounted afresh on each open, so it starts from the idea's text. */}
      <Show when={props.open}>
        <PickerBody {...props} />
      </Show>
    </Dialog>
  );
}

const rowKey = (row: LinkMapRow) =>
  row.kind === "map" ? `map:${row.map.id}` : row.kind;

function PickerBody(props: LinkMapPickerProps) {
  let input!: HTMLInputElement;
  let list: HTMLDivElement | undefined;
  const listId = createUniqueId();
  const [mode, setMode] = createSignal<LinkMapMode>(
    props.initialMode ?? "link",
  );
  // Copying starts from every map, as switching to it does.
  const [query, setQuery] = createSignal(
    mode() === "copy" ? "" : props.initialQuery,
  );
  // The highlighted row by what it offers, not where it stands, so a list
  // read again (a map made or renamed elsewhere) keeps it on the same map.
  // Unset, it is the map linked now until the filter is typed in, else the
  // first row.
  const [chosen, setChosen] = createSignal<string>();
  const [typed, setTyped] = createSignal(false);
  // Nothing to choose until the maps are read: a new map offered meanwhile
  // would take an Enter meant for a map of that name. A memo, so the key
  // handlers read the rows rather than the query behind `maps`.
  const rows = createMemo(() =>
    props.maps ? linkMapRows(props.maps, query(), mode(), props.openName) : [],
  );
  // The highlighted row, or -1 while there is none to choose: the open map's
  // row is never highlighted.
  const active = createMemo(() => {
    const list = rows();
    const want =
      chosen() ??
      (props.current && !typed() ? `map:${props.current}` : undefined);
    const at = want ? list.findIndex((row) => rowKey(row) === want) : -1;
    if (at >= 0 && choosable(list[at])) return at;
    // The map it held went away (deleted elsewhere): no other row takes
    // its place under an Enter meant for it, least of all a new map.
    if (chosen()?.startsWith("map:")) return -1;
    return list.findIndex(choosable);
  });
  // Whatever row the highlight lands on is held by its key, so a list read
  // again (a map made or renamed elsewhere, sorting above it) can't move it
  // onto another map under a waiting Enter. Typing lets go of the held row
  // after the filter moved the highlight, so this follows `chosen` too.
  createEffect(() => {
    const list = rows();
    const at = active();
    if (at < 0) return;
    const key = rowKey(list[at]);
    if (chosen() !== key) setChosen(key);
  });
  const highlight = (at: number) => {
    const row = rows()[at];
    if (row && choosable(row)) setChosen(rowKey(row));
  };
  const optionId = (at: number) => `${listId}-${at}`;

  onMount(() => {
    input.focus();
    input.select();
  });

  // An Enter pressed before the maps were read takes the highlighted row once
  // they are, unless the mode changed since. Keys typed after it don't reach
  // the filter: they would choose, or name, something not asked for.
  const [enterWaiting, setEnterWaiting] = createSignal(false);
  createEffect(() => {
    if (!enterWaiting() || !props.maps) return;
    setEnterWaiting(false);
    choose(rows()[active()]);
  });

  const choose = (row: LinkMapRow | undefined) => {
    if (!row || row.kind === "open") return;
    if (row.kind === "new") props.onCreate(row.name);
    else if (mode() === "copy") props.onCopy(row.map.id);
    else props.onLink(row.map.id, row.map.name);
  };

  // Steps over rows that can't be chosen.
  const move = (step: number) => {
    const list = rows();
    const count = list.length;
    // From no highlight, the first step lands on the first or last row.
    let next = active() >= 0 ? active() : step > 0 ? count - 1 : 0;
    for (let tried = 0; tried < count; tried++) {
      next = (next + step + count) % count;
      if (choosable(list[next])) return highlight(next);
    }
  };
  // The highlighted row stays in view: the one it starts on (the linked map,
  // perhaps far down), one moved to, and one a list read again moved.
  createEffect(() => {
    const at = active();
    rows();
    list
      ?.querySelector(`#${CSS.escape(optionId(at))}`)
      ?.scrollIntoView({ block: "nearest" });
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      if (props.maps) choose(rows()[active()]);
      else setEnterWaiting(true);
    }
  };

  const empty = () =>
    props.maps?.length === 0
      ? "There are no other maps yet."
      : `No map is called “${query().trim()}”.`;

  return (
    <div class="link-map-picker">
      <fieldset class="link-map-modes" aria-label="How to add the map">
        <For each={MODES}>
          {(option) => (
            <button
              type="button"
              class="link-map-mode"
              aria-pressed={mode() === option.mode}
              {...press(() => {
                setMode(option.mode);
                // Copying starts from every map, as a template is rarely
                // named like the idea; linking starts from the idea's text
                // again, unless the filter was typed in.
                if (!typed())
                  setQuery(option.mode === "copy" ? "" : props.initialQuery);
                setChosen(undefined);
                setEnterWaiting(false);
                input.focus();
              })}
            >
              <span class="link-map-mode-label">{option.label}</span>
              <span class="link-map-mode-detail">{option.detail}</span>
            </button>
          )}
        </For>
      </fieldset>
      <label class="link-map-filter">
        <SearchIcon class="size-4 shrink-0" />
        <input
          ref={input}
          type="text"
          autofocus
          autocomplete="off"
          spellcheck={false}
          role="combobox"
          aria-label="Filter maps by name"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active() >= 0 ? optionId(active()) : undefined}
          value={query()}
          onBeforeInput={(e) => {
            if (enterWaiting()) e.preventDefault();
          }}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setChosen(undefined);
            setTyped(true);
            setEnterWaiting(false);
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      <div
        ref={list}
        id={listId}
        class="link-map-list"
        role="listbox"
        aria-label="Maps"
      >
        <Switch>
          <Match when={!props.maps}>
            <p class="link-map-note">Loading maps…</p>
          </Match>
          <Match when={!rows().length}>
            <p class="link-map-note">
              {empty()}
              <Show when={props.maps?.length && query().trim()}>
                {" "}
                <button
                  type="button"
                  class="link-map-show-all"
                  {...press(() => {
                    setQuery("");
                    setTyped(true);
                    setChosen(undefined);
                    setEnterWaiting(false);
                    input.focus();
                  })}
                >
                  Show all maps
                </button>
              </Show>
            </p>
          </Match>
        </Switch>
        <For each={rows()}>
          {(row, at) => (
            <>
              <Show when={row.kind === "new" && at() > 0}>
                <div class="link-map-divider" aria-hidden="true" />
              </Show>
              <div
                id={optionId(at())}
                class="link-map-row"
                role="option"
                tabIndex={-1}
                aria-selected={active() === at()}
                aria-disabled={!choosable(row) || undefined}
                onMouseMove={() => highlight(at())}
                // A row that can't be chosen leaves the keys in the filter.
                {...press(() => (choosable(row) ? choose(row) : input.focus()))}
              >
                <Switch>
                  <Match when={row.kind === "open" && row.name}>
                    {(name) => (
                      <span class="link-map-text">
                        <span class="link-map-name" title={name()}>
                          “{name()}” · This map is open
                        </span>
                        <span class="link-map-detail">
                          {mode() === "copy"
                            ? "Its ideas are already here"
                            : "Ideas in it can’t link to it"}
                        </span>
                      </span>
                    )}
                  </Match>
                  <Match when={row.kind === "map" && row.map}>
                    {(map) => (
                      <>
                        <span class="link-map-text">
                          <span class="link-map-name" title={map().name}>
                            {map().name}
                            <Show when={map().id === props.current}>
                              <span class="link-map-current">Linked</span>
                            </Show>
                          </span>
                          <Show when={mapChoiceDetail(map(), props.maps ?? [])}>
                            {(label) => (
                              <span class="link-map-detail">{label()}</span>
                            )}
                          </Show>
                        </span>
                        <span class="link-map-thumb">
                          <MapThumb shape={map().shape} />
                        </span>
                      </>
                    )}
                  </Match>
                  <Match when={row.kind === "new" && row.name}>
                    {(name) => (
                      <>
                        <span class="link-map-text">
                          <span class="link-map-name">
                            New map “{clipName(name())}”
                          </span>
                          <span class="link-map-detail">
                            Empty, and linked here
                          </span>
                        </span>
                        <span class="link-map-thumb link-map-new">
                          <PlusIcon class="size-4" />
                        </span>
                      </>
                    )}
                  </Match>
                </Switch>
              </div>
            </>
          )}
        </For>
      </div>
      <div class="link-map-footer">
        <button
          type="button"
          class="map-control outlined"
          {...press(props.onClose)}
        >
          Cancel
        </button>
        <button
          type="button"
          class="primary-button"
          disabled={active() < 0}
          {...press(() => choose(rows()[active()]))}
        >
          {mode() === "copy" ? "Copy" : "Link"}
        </button>
      </div>
    </div>
  );
}
