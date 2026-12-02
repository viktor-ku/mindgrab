import type { JSX } from "solid-js";

// Stroke icons drawn on a 20px grid. Each is decorative; the owning control
// supplies the accessible name.
function Icon(props: { children: JSX.Element; class?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class ?? "size-4.5"}
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

type IconProps = { class?: string };

export const UndoIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M7.5 5 4 8.5 7.5 12" />
    <path d="M4.5 8.5h7a4.5 4.5 0 0 1 0 9H9" />
  </Icon>
);

export const RedoIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M12.5 5 16 8.5 12.5 12" />
    <path d="M15.5 8.5h-7a4.5 4.5 0 0 0 0 9H11" />
  </Icon>
);

export const MenuIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" />
  </Icon>
);

export const SearchIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <circle cx="8.75" cy="8.75" r="5.25" />
    <path d="m12.5 12.5 4 4" />
  </Icon>
);

export const ChevronDownIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="m6 8 4 4 4-4" />
  </Icon>
);

export const ChevronRightIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="m8 6 4 4-4 4" />
  </Icon>
);

export const PlusIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M10 4.5v11M4.5 10h11" />
  </Icon>
);

export const MinusIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M4.5 10h11" />
  </Icon>
);

export const FitMapIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M3.5 7.5v-4h4M16.5 7.5v-4h-4M3.5 12.5v4h4M16.5 12.5v4h-4" />
    <rect x="7" y="7.5" width="6" height="5" rx="1" />
  </Icon>
);

export const ChildIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <rect x="2.75" y="3.5" width="6" height="4.5" rx="1" />
    <rect x="11.25" y="12" width="6" height="4.5" rx="1" />
    <path d="M5.75 8v3.25a3 3 0 0 0 3 3h2.5" />
  </Icon>
);

export const SiblingIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <rect x="7" y="3" width="8.5" height="4.5" rx="1" />
    <rect x="7" y="12.5" width="8.5" height="4.5" rx="1" />
    <path d="M3.5 5.25v9.5h3.5M3.5 5.25H7" />
  </Icon>
);

export const FoldIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="m6 7 4-3.5L14 7M6 13l4 3.5 4-3.5" />
  </Icon>
);

export const UnfoldIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="m6 3.5 4 3.5 4-3.5M6 16.5l4-3.5 4 3.5" />
  </Icon>
);

export const FocusIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M3.5 7V4.5a1 1 0 0 1 1-1H7M13 3.5h2.5a1 1 0 0 1 1 1V7M16.5 13v2.5a1 1 0 0 1-1 1H13M7 16.5H4.5a1 1 0 0 1-1-1V13" />
    <circle cx="10" cy="10" r="2.5" />
  </Icon>
);

export const MoreIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M5 10h.01M10 10h.01M15 10h.01" stroke-width="2.6" />
  </Icon>
);

export const CloseIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />
  </Icon>
);

export const LockIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <rect x="4.5" y="9" width="11" height="8" rx="2" />
    <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
  </Icon>
);

export const ArrowLeftIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M9 5 4 10l5 5M4.5 10h11" />
  </Icon>
);

export const BrandMark = (props: IconProps) => (
  <svg
    viewBox="0 0 24 24"
    class={props.class ?? "size-6"}
    aria-hidden="true"
    fill="none"
  >
    <rect width="24" height="24" rx="7" fill="#6b3df5" />
    <path
      d="M13.2 4.5 7.5 13h4l-.7 6.5L16.5 11h-4z"
      fill="#f3eeff"
      stroke="#f3eeff"
      stroke-width="1"
      stroke-linejoin="round"
    />
  </svg>
);

// The outline's toggle. Open, its lines fold into the close cross: the top and
// bottom lines turn into the two strokes and the rest fades. Every line is
// drawn centred on its own origin and placed from CSS (`.outline-morph`), so
// the change animates.
export const OutlineIcon = (props: IconProps & { open?: boolean }) => (
  <Icon class={`outline-morph ${props.class ?? "size-4.5"}`}>
    <g data-open={props.open ? "" : undefined}>
      <path class="outline-morph-top" d="M-6.364 0h12.728" />
      <path class="outline-morph-middle" d="M-6.364 0h12.728" />
      <path class="outline-morph-bottom" d="M-6.364 0h12.728" />
      <path class="outline-morph-dot" d="M0 0h.01" stroke-width="2.4" />
      <path class="outline-morph-dot" d="M0 0h.01" stroke-width="2.4" />
      <path class="outline-morph-dot" d="M0 0h.01" stroke-width="2.4" />
    </g>
  </Icon>
);

// A target: find this idea on the map.
export const LocateIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <circle cx="10" cy="10" r="5" />
    <path d="M10 2.5V5M10 15v2.5M2.5 10H5M15 10h2.5" />
    <circle cx="10" cy="10" r="1.25" fill="currentColor" stroke="none" />
  </Icon>
);

export const NoteIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M5 3.5h7l3 3v10H5z" />
    <path d="M12 3.5v3h3M7.5 10h5M7.5 13h3.5" />
  </Icon>
);

// Note formatting.
export const BoldIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path
      stroke-width="2"
      d="M6.5 4.5h4.25a2.75 2.75 0 0 1 0 5.5H6.5zM6.5 10h5a2.75 2.75 0 0 1 0 5.5h-5z"
    />
  </Icon>
);

export const ItalicIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M9 4.5h6M5 15.5h6M12 4.5l-4 11" />
  </Icon>
);

export const StrikeIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M3.5 10h13" />
    <path d="M13.5 6.25c-.5-1.15-1.75-1.75-3.4-1.75-1.95 0-3.35.95-3.35 2.45 0 .75.35 1.35 1 1.8" />
    <path d="M6.5 13.6c.5 1.2 1.8 1.9 3.6 1.9 2.05 0 3.4-1 3.4-2.55 0-.5-.15-.95-.45-1.3" />
  </Icon>
);

export const BulletListIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M8 5.5h8.5M8 10h8.5M8 14.5h8.5" />
    <circle cx="4.5" cy="5.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="4.5" cy="10" r="1" fill="currentColor" stroke="none" />
    <circle cx="4.5" cy="14.5" r="1" fill="currentColor" stroke="none" />
  </Icon>
);

export const NumberedListIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M9 6h7.5M9 14h7.5" />
    <path stroke-width="1.3" d="M3.75 4.6 5 3.75V8.5" />
    <path
      stroke-width="1.3"
      d="M3.6 12.6a1.2 1.2 0 0 1 2.3.45c0 .9-2.3 2.55-2.3 2.55h2.4"
    />
  </Icon>
);

export const ChecklistIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <rect x="3" y="3.75" width="4.5" height="4.5" rx="1" />
    <rect x="3" y="11.75" width="4.5" height="4.5" rx="1" />
    <path d="M10 6h6.5M10 14h6.5M4.2 6l.9.9L6.5 5" />
  </Icon>
);

export const QuoteIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M4.5 4.5v11M8.5 6.5h8M8.5 10h8M8.5 13.5h5" />
  </Icon>
);

export const CheckIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="m4.5 10.5 3.5 3.5 7.5-8.5" />
  </Icon>
);

// The sections of the preferences.
export const CloudIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M6 15.5h8.25a3.25 3.25 0 0 0 .6-6.44 5 5 0 0 0-9.6 1.1A2.7 2.7 0 0 0 6 15.5Z" />
  </Icon>
);

export const DropletIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M10 2.75c2.75 3.25 4.5 5.5 4.5 7.9a4.5 4.5 0 1 1-9 0c0-2.4 1.75-4.65 4.5-7.9Z" />
  </Icon>
);

export const BranchIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M3 10h5M8 10V7q0-2 2-2h7M8 10h9M8 10v3q0 2 2 2h7" />
  </Icon>
);

export const ContrastIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <circle cx="10" cy="10" r="6.75" />
    <path
      d="M10 3.25a6.75 6.75 0 0 1 0 13.5Z"
      fill="currentColor"
      stroke="none"
    />
  </Icon>
);

export const KeyboardIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <rect x="2.25" y="5.25" width="15.5" height="9.5" rx="2" />
    <path d="M5.75 8.5h.01M10 8.5h.01M14.25 8.5h.01M7 11.75h6" />
  </Icon>
);

export const ShieldIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M10 2.75 4.5 5v4.5c0 3.6 2.3 6.5 5.5 7.75 3.2-1.25 5.5-4.15 5.5-7.75V5L10 2.75Z" />
  </Icon>
);

// An eye: looking inside a linked map without opening it.
export const EyeIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z" />
    <circle cx="10" cy="10" r="2.25" />
  </Icon>
);

// A small map in a frame with an arrow out: open the linked map.
export const OpenMapIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M10.5 3.5h-6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6" />
    <path d="M13 3.5h3.5V7M16.5 3.5 10 10" />
  </Icon>
);

// Two chain links: an idea that stands for another map.
export const LinkIcon = (props: IconProps) => (
  <Icon class={props.class}>
    <path d="M8.5 11.5a3 3 0 0 0 4.24 0l2.83-2.83a3 3 0 0 0-4.24-4.24L10.5 5.26" />
    <path d="M11.5 8.5a3 3 0 0 0-4.24 0l-2.83 2.83a3 3 0 0 0 4.24 4.24l.83-.83" />
  </Icon>
);
