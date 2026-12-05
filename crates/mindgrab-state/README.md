# Shared Rust state

`mindgrab-state` owns the Loro document, commands, validation, tree projection,
text diffing, cursors, IME rebasing and local undo. The backend and the browser
(as WASM) share it; `state:build` generates TypeScript types from it.

```rust
use mindgrab_state::{Color, Command, Project};

let mut project = Project::new("My mind map")?;
let root = project.apply(Command::CreateNode {
    parent: None,
    index: None,
    text: "An idea 🦀".into(),
    color: Color::shade("sky", 400).unwrap(),
    fill: None,
})?.created_node.unwrap();
project.apply(Command::SetText { id: root, text: "A better idea 🦀".into() })?;
let bytes = project.snapshot()?;
let mut other_replica = Project::from_snapshot(&bytes)?;
other_replica.merge(&project.snapshot()?)?;
let view = other_replica.view()?;
# Ok::<(), mindgrab_state::StateError>(())
```

Undo is local, transformed over remote edits, and keeps 100 steps; typing groups
into one step. Node IDs live in metadata, so they survive undo recreating a tree
node; if concurrent undo recreates one twice, the first visible branch wins.

Colors are Tailwind shades such as `sky-400` (`COLOR_FAMILIES` × `COLOR_SHADES`) or
the eight `NAMED_COLORS`. Other text invalidates the document.

`Preference` types each account preference: `quickColors`, `newIdeaColor`,
`linkStyle` (`freeform`, `rounded`, `square`), `saveLocally`, `saveInCloud`,
`analyticsConsent` and `theme` (`light`, `dark`, `system`). A `PreferenceRow` is
`global` or per `map`; the map's wins. Consent and theme are global only. Older maps
kept some of these in document metadata; the view reports them as `legacy`, and
`ForgetLegacyPreferences` (not undoable) removes them.

Deleting never moves another idea. `DeleteNode { id, gap }` keeps the branch's space
as `gap` on the next sibling, else `endGap` on the parent; `MoveNode` does the same.
`CreateNode`/`CreateSibling` take an optional `fill` from that gap. `SetGaps` sets
both directly. Gaps are capped at `MAX_GAP`.

Replicas first exchange complete snapshots, then only changes beyond a version
(`updates_since`) or head (`outgoing`). Imports are validated on a disposable
replica first; malformed data and missing dependencies are refused, and the sender
falls back to a full snapshot. Limits: 10 MiB snapshots, 10,000 tree entries,
65,536 UTF-16 units of text, 200-byte names.

`head` names a version by its latest `counter@peer` ids, sorted and comma-joined,
within `MAX_HEAD_BYTES`. `version_at` resolves a head the document holds. `outgoing`
answers a replica at a head with nothing, the changes since, or a request for the
full snapshot.

Notes: `SetNote` and `EditNote` follow the text rules. The note container is created
deterministically on first edit, so concurrent first edits merge. `note_cursor`,
`resolve_note_cursor` and `edit_note_draft` mirror the text APIs; in the webapp,
use `bindTextarea(input, doc, id, onValue, "note")` and dispose it on close.

Run `mise run state:test`, `mise run state:check` and `mise run state:interop`.
