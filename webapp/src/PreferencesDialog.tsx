import type { JSX } from "solid-js";
import { For, Show } from "solid-js";
import { analyticsEnabled, consent, setConsent } from "./analytics";
import type { PreferenceTab } from "./app-search";
import { ColorSettings } from "./ColorSettings";
import { Dialog } from "./Dialog";
import {
  BranchIcon,
  CheckIcon,
  CloudIcon,
  ContrastIcon,
  DropletIcon,
  KeyboardIcon,
  LockIcon,
  ShieldIcon,
  UndoIcon,
} from "./icons";
import { connectionPath } from "./mind-map";
import { press } from "./press";
import type {
  ColorPreferences,
  LinkStyle,
  PreferenceLevel,
  PreferenceName,
  PreferenceScope,
  SavingPreferences,
  Theme,
} from "./preferences";
import type { CloudStatus } from "./project-sync";
import { ShortcutsSettings } from "./ShortcutsSettings";

// The sections, in the order the side lists them: what a map can set for
// itself first, then what is the same on every map.
const SECTIONS: {
  id: PreferenceTab;
  label: string;
  icon: (props: { class?: string }) => JSX.Element;
}[] = [
  { id: "saving", label: "Saving", icon: CloudIcon },
  { id: "colors", label: "Colors", icon: DropletIcon },
  { id: "connections", label: "Connections", icon: BranchIcon },
  { id: "appearance", label: "Appearance", icon: ContrastIcon },
  { id: "shortcuts", label: "Shortcuts", icon: KeyboardIcon },
  { id: "privacy", label: "Privacy", icon: ShieldIcon },
];

export function PreferencesDialog(props: {
  open: boolean;
  onClose: () => void;
  // The section shown, from the address; saving when absent.
  section?: PreferenceTab;
  onSection: (section: PreferenceTab) => void;
  // Where maps are kept, for the scope.
  saving: SavingPreferences;
  onChange: (value: SavingPreferences) => void;
  // Which maps Saving, Colors and Connections edit: this one, or all of them.
  scope: PreferenceScope;
  onScope: (scope: PreferenceScope) => void;
  // The values for that scope.
  colors: ColorPreferences;
  onColors: (value: ColorPreferences) => void;
  links: LinkStyle;
  onLinks: (value: LinkStyle) => void;
  // What this map sets for itself, and a way to stop setting it.
  own: PreferenceLevel;
  onReset: (names: PreferenceName[]) => void;
  busy: boolean;
  error: string;
  cloudStatus?: CloudStatus;
  signedIn: boolean;
  onExport: () => void;
  // Starts sign-in; absent while signed in or while the account is checked.
  onSignIn?: () => void;
  // The theme the app wears, on every map.
  theme: Theme;
  onTheme: (theme: Theme) => void;
  // What a scroll wheel does on the canvas, on this device.
  wheelMode: "pan" | "zoom";
  onWheelMode: (mode: "pan" | "zoom") => void;
}) {
  let firstSwitch: HTMLButtonElement | undefined;
  // Privacy is only in builds that collect analytics.
  const sections = () =>
    SECTIONS.filter((item) => item.id !== "privacy" || analyticsEnabled);
  // A section that is not offered, such as Privacy without analytics, shows
  // saving.
  const current = () =>
    sections().some((item) => item.id === props.section)
      ? (props.section as PreferenceTab)
      : "saving";
  // Without an account cloud saving cannot run, so local off means memory only.
  const memoryOnly = () =>
    !props.saving.local && (!props.saving.cloud || !props.signedIn);
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title="Preferences"
      closeLabel="Close preferences"
      variant="center"
      size="large"
      bare
    >
      <div class="flex min-h-0 flex-1 flex-col sm:flex-row">
        <div class="preferences-side">
          <h2 class="preferences-title font-display">Preferences</h2>
          <nav aria-label="Preference sections" class="preferences-nav">
            <For each={sections()}>
              {(item) => (
                <button
                  type="button"
                  class="menu-item"
                  aria-current={current() === item.id ? "true" : undefined}
                  // Where the sections every map shares begin.
                  data-break={item.id === "appearance" ? "" : undefined}
                  {...press(() => props.onSection(item.id))}
                >
                  {item.icon({ class: "size-4.5 shrink-0" })}
                  {item.label}
                </button>
              )}
            </For>
          </nav>
        </div>
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Stays put while the section scrolls, and stands where it does
              in every section, with or without a scope beside it. */}
          <header class="preferences-head">
            <h3 class="font-display text-xl font-semibold">
              {sections().find((item) => item.id === current())?.label}
            </h3>
            <Show when={SCOPED[current()]}>
              <fieldset class="style-segments inline" aria-label="Applies to">
                <For each={SCOPES}>
                  {(option) => (
                    <button
                      type="button"
                      class="style-segment"
                      aria-pressed={props.scope === option.scope}
                      {...press(() => props.onScope(option.scope))}
                    >
                      {option.label}
                    </button>
                  )}
                </For>
              </fieldset>
            </Show>
          </header>
          {/* Positioned so sr-only legends, such as the one in Shortcuts, stay
              inside this scroller rather than overflowing the dialog. */}
          <div class="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-8">
            <div class="preferences-body">
              {/* One line under every title: which maps the section is for. */}
              <div class="preferences-note">
                <Show
                  when={SCOPED[current()]}
                  fallback={
                    <p>
                      {current() === "shortcuts"
                        ? "Press ? with nothing selected to open this list from the map. The keys cannot be changed yet."
                        : current() === "privacy"
                          ? "With your permission, we use cookies to learn how Mindgrab is used, such as how many ideas a map has and which features are opened, and link this to your account when you sign in. Your maps, notes, and project names are never sent. If you decline, we only count usage anonymously, without cookies."
                          : "For every map."}
                    </p>
                  }
                >
                  {(section) => (
                    <ScopeNote
                      scope={props.scope}
                      own={props.own}
                      onReset={props.onReset}
                      names={section().names}
                      what={section().what}
                    />
                  )}
                </Show>
              </div>
              <Show when={current() === "saving"}>
                <div class="settings">
                  <For
                    each={[
                      {
                        key: "local" as const,
                        label: "Save locally",
                        description: "Keep a copy in this browser.",
                      },
                      {
                        key: "cloud" as const,
                        label: "Save in Mindgrab Cloud",
                        description:
                          "Keep a copy in your account and sync across devices.",
                      },
                    ]}
                  >
                    {(option) => {
                      // Cloud saving needs an account, so until there is one the row is
                      // locked and offers sign-in instead of a switch that does nothing.
                      const locked = () =>
                        option.key === "cloud" && !props.signedIn;
                      return (
                        <div class="setting">
                          <div>
                            <p
                              id={`saving-${option.key}`}
                              class="setting-label"
                              classList={{ "text-stone-500": locked() }}
                            >
                              {option.label}
                              <Show when={locked()}>
                                <LockIcon class="size-4 shrink-0 text-stone-400" />
                              </Show>
                            </p>
                            {/* What turning it off costs is said on the switch
                                that does it. */}
                            <p
                              id={`saving-${option.key}-description`}
                              class="setting-description"
                            >
                              {locked()
                                ? "Sign in to keep a copy in your account and sync across devices."
                                : `${option.description} ${
                                    props.scope === "map"
                                      ? "Turning it off deletes that copy."
                                      : "Turning it off deletes a map's copy the next time the map opens."
                                  }`}
                            </p>
                          </div>
                          <Show
                            when={!locked()}
                            fallback={
                              <button
                                type="button"
                                class="map-control outlined shrink-0"
                                aria-describedby={`saving-${option.key}-description`}
                                // Absent while the account is still being checked.
                                disabled={!props.onSignIn}
                                {...press(() => props.onSignIn?.())}
                              >
                                Sign in
                              </button>
                            }
                          >
                            <button
                              ref={(el) => {
                                if (option.key === "local") firstSwitch = el;
                              }}
                              type="button"
                              role="switch"
                              aria-checked={props.saving[option.key]}
                              aria-labelledby={`saving-${option.key}`}
                              aria-describedby={`saving-${option.key}-description`}
                              class="saving-switch"
                              aria-disabled={props.busy}
                              data-busy={props.busy ? "" : undefined}
                              {...press(() => {
                                if (props.busy) return;
                                props.onChange({
                                  ...props.saving,
                                  [option.key]: !props.saving[option.key],
                                });
                              })}
                            />
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                  {/* A backup is of the open map, whichever maps the switches
                      are for. */}
                  <Show when={props.scope === "map"}>
                    <div class="setting">
                      <div>
                        <p class="setting-label">Backup file</p>
                        <p
                          id="saving-backup-description"
                          class="setting-description"
                        >
                          Download this map as a file. Import it later, here or
                          in another browser, to continue working.
                        </p>
                      </div>
                      <button
                        type="button"
                        class="map-control outlined shrink-0"
                        aria-describedby="saving-backup-description"
                        {...press(props.onExport)}
                      >
                        Export backup
                      </button>
                    </div>
                  </Show>
                </div>
                <Show when={memoryOnly()}>
                  <div class="mt-4 rounded-xl border border-warn-line bg-warn-soft p-4 text-sm leading-6 text-warn-ink">
                    <Show
                      when={props.scope === "map"}
                      fallback={
                        <>
                          <p class="font-semibold">
                            Maps that follow these switches live only in memory.
                          </p>
                          <p>
                            Export a backup of each one before closing or
                            reloading its tab.
                          </p>
                        </>
                      }
                    >
                      <p class="font-semibold">
                        This map lives only in memory.
                      </p>
                      <p>
                        Export a backup before closing or reloading this tab.
                        Import it when you want to continue working.
                      </p>
                    </Show>
                  </div>
                </Show>
                <Show
                  when={
                    props.scope === "map" &&
                    !props.saving.local &&
                    props.saving.cloud &&
                    props.signedIn
                  }
                >
                  <p class="mt-4 text-sm leading-6 text-stone-600">
                    Wait for the green save dot before leaving, or export a
                    backup. This browser will not keep a copy.
                  </p>
                </Show>
                <p role="status" class="text-sm text-stone-600 not-empty:mt-4">
                  {props.busy
                    ? "Updating storage…"
                    : props.cloudStatus?.status === "deleting"
                      ? "Deleting the existing cloud copy…"
                      : ""}
                </p>
                <Show
                  when={
                    !props.saving.cloud &&
                    props.cloudStatus &&
                    "message" in props.cloudStatus
                  }
                >
                  <p role="alert" class="mt-3 text-sm text-warn">
                    Cloud deletion has not been confirmed.{" "}
                    {props.cloudStatus && "message" in props.cloudStatus
                      ? props.cloudStatus.message
                      : ""}
                  </p>
                </Show>
                <Show when={props.error}>
                  <p role="alert" class="mt-3 text-sm text-bad">
                    {props.error}
                  </p>
                  <button
                    type="button"
                    class="map-control outlined mt-2"
                    disabled={props.busy}
                    {...press(() => {
                      props.onChange(props.saving);
                      // This button disables itself and then goes away.
                      firstSwitch?.focus();
                    })}
                  >
                    Retry
                  </button>
                </Show>
              </Show>
              <Show when={current() === "appearance"}>
                <fieldset class="choice-cards">
                  <legend class="sr-only">Theme</legend>
                  <For each={THEMES}>
                    {(option) => (
                      <label class="choice-card">
                        <input
                          type="radio"
                          name="theme"
                          checked={props.theme === option.theme}
                          onChange={() => props.onTheme(option.theme)}
                        />
                        <ThemePreview theme={option.theme} />
                        <span class="choice-card-label">
                          {option.label}
                          <CheckIcon class="size-4" />
                        </span>
                      </label>
                    )}
                  </For>
                </fieldset>
              </Show>
              <Show when={current() === "colors"}>
                <ColorSettings
                  colors={props.colors}
                  onChange={props.onColors}
                />
              </Show>
              <Show when={current() === "connections"}>
                <fieldset class="choice-cards">
                  <legend class="sr-only">Connection style</legend>
                  <For each={LINK_STYLES}>
                    {(option) => (
                      <label class="choice-card">
                        <input
                          type="radio"
                          name="link-style"
                          checked={props.links === option.style}
                          onChange={() => props.onLinks(option.style)}
                        />
                        <LinkPreview style={option.style} />
                        <span class="choice-card-label">
                          {option.label}
                          <CheckIcon class="size-4" />
                        </span>
                      </label>
                    )}
                  </For>
                </fieldset>
              </Show>
              <Show when={current() === "shortcuts"}>
                <ShortcutsSettings
                  wheelMode={props.wheelMode}
                  onWheelMode={props.onWheelMode}
                />
              </Show>
              <Show when={current() === "privacy"}>
                <div class="settings">
                  <div class="setting">
                    <div>
                      <p id="analytics-choice" class="setting-label">
                        Usage analytics
                      </p>
                      <p class="setting-description">
                        {props.signedIn
                          ? "Your answer applies to your account, on every device you sign in on."
                          : "Your answer applies to this browser, and to your account once you sign in."}
                      </p>
                    </div>
                    <fieldset
                      class="style-segments inline"
                      aria-labelledby="analytics-choice"
                    >
                      <button
                        type="button"
                        class="style-segment"
                        aria-pressed={consent() === "granted"}
                        {...press(() => setConsent("granted"))}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        class="style-segment"
                        aria-pressed={consent() === "denied"}
                        {...press(() => setConsent("denied"))}
                      >
                        Decline
                      </button>
                    </fieldset>
                  </div>
                </div>
                {/* The pressed segment already shows an answer; only its
                    absence needs saying in sight. */}
                <p
                  role="status"
                  class="mt-3 text-sm text-stone-500"
                  classList={{ "sr-only": consent() !== "pending" }}
                >
                  {consent() === "granted"
                    ? "You accepted analytics."
                    : consent() === "denied"
                      ? "You declined analytics."
                      : "You have not chosen yet."}
                </p>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

// Whether this map sets the section's settings itself, under the section's
// title. A map that does can go back to the settings for all maps.
function ScopeNote(props: {
  scope: PreferenceScope;
  own: PreferenceLevel;
  onReset: (names: PreferenceName[]) => void;
  names: PreferenceName[];
  what: string;
}) {
  const own = () => props.names.some((name) => props.own[name] !== undefined);
  return (
    <Show
      when={props.scope === "map"}
      fallback={<p>For every map without {props.what} of its own.</p>}
    >
      <Show
        when={own()}
        fallback={
          <p>
            This map uses your {props.what} for all maps until you change it
            here.
          </p>
        }
      >
        <p>
          <span aria-hidden="true" class="scope-dot" />
          This map has its own {props.what}.
        </p>
        <button
          type="button"
          class="scope-reset"
          {...press(() => props.onReset(props.names))}
        >
          <UndoIcon class="size-3.5" />
          Use the {props.what} for all maps
        </button>
      </Show>
    </Show>
  );
}

// The sections whose settings apply to this map or to all maps. The rest,
// such as Appearance and Shortcuts, are for all maps and show no scope.
const SCOPED: Partial<
  Record<PreferenceTab, { names: PreferenceName[]; what: string }>
> = {
  saving: { names: ["saveLocally", "saveInCloud"], what: "saving" },
  colors: { names: ["quickColors", "newIdeaColor"], what: "colors" },
  connections: { names: ["linkStyle"], what: "connection style" },
};

const SCOPES: { scope: PreferenceScope; label: string }[] = [
  { scope: "map", label: "This map" },
  { scope: "global", label: "All maps" },
];

const LINK_STYLES: { style: LinkStyle; label: string }[] = [
  { style: "rounded", label: "Rounded" },
  { style: "square", label: "Square" },
  { style: "freeform", label: "Freeform" },
];

const THEMES: { theme: Theme; label: string }[] = [
  { theme: "light", label: "Light" },
  { theme: "dark", label: "Dark" },
  { theme: "system", label: "System" },
];

// The app in miniature, wearing a theme: a map on the canvas with its
// toolbars. It is drawn with the tokens of the theme it names (see
// `data-theme` in index.css), so the picture changes with the stylesheet.
// The one for the device is light with its right half dark.
function ThemePreview(props: { theme: Theme }) {
  const scene = (theme: "light" | "dark", from = 0) => (
    <svg
      data-theme={theme}
      aria-hidden="true"
      x={from}
      width={136 - from}
      height="80"
      viewBox={`${from} 0 ${136 - from} 80`}
    >
      <rect class="theme-preview-paper" width="136" height="80" />
      <path
        class="theme-preview-link"
        d="M74 40h9M83 40V27.5q0-3 3-3h6M83 40h9M83 40v12.5q0 3 3 3h6"
      />
      <rect class="theme-preview-root" x="44" y="33" width="30" height="14" />
      <rect class="theme-preview-card" x="92" y="20" width="32" height="9" />
      <rect fill="#bedbff" x="92" y="35.5" width="24" height="9" />
      <rect fill="#fff085" x="92" y="51" width="28" height="9" />
      <For each={ISLANDS}>
        {(island) => (
          <>
            <rect
              class="theme-preview-island"
              x={island.x}
              y={island.y}
              width={island.width}
              height="10"
              rx="3"
            />
            <For each={island.marks}>
              {(mark) => (
                <rect
                  class={
                    mark.accent ? "theme-preview-accent" : "theme-preview-ink"
                  }
                  x={island.x + mark.x}
                  y={island.y + (mark.accent ? 2.5 : 4)}
                  width={mark.width}
                  height={mark.accent ? 5 : 2}
                  rx={mark.accent ? 1.5 : 1}
                />
              )}
            </For>
          </>
        )}
      </For>
    </svg>
  );
  return (
    <svg viewBox="0 0 136 80" class="choice-card-picture" aria-hidden="true">
      {scene(props.theme === "dark" ? "dark" : "light")}
      <Show when={props.theme === "system"}>{scene("dark", 68)}</Show>
    </svg>
  );
}
// The toolbars in the picture: the map's name, the tools and the selection's.
const ISLANDS: {
  x: number;
  y: number;
  width: number;
  marks: { x: number; width: number; accent?: boolean }[];
}[] = [
  {
    x: 6,
    y: 6,
    width: 38,
    marks: [
      { x: 2.5, width: 5, accent: true },
      { x: 10.5, width: 18 },
    ],
  },
  {
    x: 102,
    y: 6,
    width: 28,
    marks: [
      { x: 4, width: 8 },
      { x: 16, width: 8 },
    ],
  },
  {
    x: 46,
    y: 66,
    width: 44,
    marks: [
      { x: 4, width: 10 },
      { x: 17, width: 10 },
      { x: 30, width: 10 },
    ],
  },
];

// A parent and three children drawn in a style, with the map's own lines.
function LinkPreview(props: { style: LinkStyle }) {
  const box = (x: number, y: number, width: number) => ({
    id: "",
    text: "",
    x,
    y,
    width,
    height: 14,
  });
  const parent = box(8, 33, 36);
  const children = [box(76, 9, 52), box(76, 33, 40), box(76, 57, 46)];
  return (
    <svg
      viewBox="0 0 136 80"
      class="choice-card-picture bg-(--paper)"
      aria-hidden="true"
    >
      <For each={children}>
        {(child) => (
          <path
            d={connectionPath({ from: parent, to: child }, props.style)}
            fill="none"
            class="stroke-stone-400"
            stroke-width="1.5"
          />
        )}
      </For>
      <For each={[parent, ...children]}>
        {(node, index) => (
          <rect
            x={node.x}
            y={node.y}
            width={node.width}
            height={node.height}
            rx="1"
            class={index() === 0 ? "fill-(--root)" : "fill-(--card)"}
          />
        )}
      </For>
    </svg>
  );
}
