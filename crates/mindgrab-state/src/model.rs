use serde::{Deserialize, Serialize};

pub const FORMAT: &str = "mindgrab-loro-v1";
pub const SCHEMA_VERSION: i64 = 1;
pub const MAX_NODES: usize = 10_000;
pub const MAX_TEXT_UTF16: usize = 65_536;
pub const MAX_NAME_BYTES: usize = 200;
/// The largest document the server receives or stores, kept below the most a
/// Postgres value can hold. No map is expected to come near it.
pub const MAX_SNAPSHOT_BYTES: usize = 1_000_000_000;
/// The longest head a version is named by. One id takes at most 31 bytes, so
/// only a document with over a hundred concurrent latest changes exceeds it.
pub const MAX_HEAD_BYTES: usize = 4096;
/// The most space a gap can keep, far taller than any map. Gaps add up when
/// ideas are deleted or moved; capping each sum here keeps it finite.
pub const MAX_GAP: f64 = 1e9;

/// Tailwind's hue families, in the order of its palette.
pub const COLOR_FAMILIES: [&str; 26] = [
    "red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue",
    "indigo", "violet", "purple", "fuchsia", "pink", "rose", "slate", "gray", "zinc", "neutral",
    "stone", "mauve", "olive", "mist", "taupe",
];
/// Tailwind's shades of each family, lightest first.
pub const COLOR_SHADES: [u16; 11] = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
/// The colors ideas had before Tailwind shades. Each keeps its own look: a
/// light card, and a strong fill on a central idea.
pub const NAMED_COLORS: [&str; 8] = [
    "blue", "teal", "green", "amber", "orange", "rose", "violet", "slate",
];

/// An idea's color: one of the named colors, or one Tailwind shade such as
/// `sky-400` that fills the card exactly. Stored as that text.
///
/// Every `Color` is a real one: it is made from the constants, from
/// [`Color::shade`] or by parsing its text, never from raw indexes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Color(Kind);

/// Indexes into the tables above, always in range.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    Named(u8),
    Shade { family: u8, shade: u8 },
}

impl Color {
    pub const BLUE: Self = Self(Kind::Named(0));
    pub const TEAL: Self = Self(Kind::Named(1));
    pub const GREEN: Self = Self(Kind::Named(2));
    pub const AMBER: Self = Self(Kind::Named(3));
    pub const ORANGE: Self = Self(Kind::Named(4));
    pub const ROSE: Self = Self(Kind::Named(5));
    pub const VIOLET: Self = Self(Kind::Named(6));
    pub const SLATE: Self = Self(Kind::Named(7));

    /// A Tailwind shade, such as `Color::shade("sky", 400)`.
    pub fn shade(family: &str, shade: u16) -> Option<Self> {
        Some(Self(Kind::Shade {
            family: COLOR_FAMILIES.iter().position(|f| *f == family)? as u8,
            shade: COLOR_SHADES.iter().position(|s| *s == shade)? as u8,
        }))
    }
}

impl Color {
    /// Whether a person can choose it now: white (the `slate` card) or a
    /// shade. The other named colors only stay on ideas that already have
    /// them.
    pub fn is_pickable(self) -> bool {
        self == Self::SLATE || matches!(self.0, Kind::Shade { .. })
    }
}

/// The colors a map offers at once in its style panel, before any are chosen:
/// white, then light red, green, blue and yellow.
pub const DEFAULT_QUICK_COLORS: [&str; 5] =
    ["slate", "red-200", "green-200", "blue-200", "yellow-200"];

/// The color choices older maps kept in their documents: the quick colors in
/// their order, and the color new ideas start with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ColorPreferences {
    #[cfg_attr(feature = "bindings", ts(type = "Array<Color>"))]
    pub quick: Vec<Color>,
    #[cfg_attr(feature = "bindings", ts(type = "Color"))]
    pub new_ideas: Color,
}

impl Default for ColorPreferences {
    fn default() -> Self {
        Self {
            quick: DEFAULT_QUICK_COLORS
                .iter()
                .map(|color| color.parse().expect("default colors are valid"))
                .collect(),
            new_ideas: Color::SLATE,
        }
    }
}

impl Default for Color {
    fn default() -> Self {
        Self::BLUE
    }
}

impl std::fmt::Display for Color {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.0 {
            Kind::Named(index) => f.write_str(NAMED_COLORS[index as usize]),
            Kind::Shade { family, shade } => write!(
                f,
                "{}-{}",
                COLOR_FAMILIES[family as usize], COLOR_SHADES[shade as usize]
            ),
        }
    }
}

impl std::str::FromStr for Color {
    type Err = String;

    fn from_str(value: &str) -> std::result::Result<Self, Self::Err> {
        let invalid = || format!("Invalid node color: {value}");
        if let Some(index) = NAMED_COLORS.iter().position(|name| *name == value) {
            return Ok(Self(Kind::Named(index as u8)));
        }
        let (family, shade) = value.rsplit_once('-').ok_or_else(invalid)?;
        // Digits only, so "+400" or "0400" are not another spelling.
        if shade.is_empty() || shade.starts_with('0') || !shade.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(invalid());
        }
        let shade = shade.parse().map_err(|_| invalid())?;
        Self::shade(family, shade).ok_or_else(invalid)
    }
}

impl TryFrom<String> for Color {
    type Error = String;

    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        value.parse()
    }
}

impl From<Color> for String {
    fn from(color: Color) -> Self {
        color.to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

/// How a map draws the lines from an idea to its children: `freeform` curves
/// that each run straight to their child, or a tree whose lines share a spine
/// beside the parent and turn into each child, with `rounded` or `square`
/// corners. Maps that never chose one draw a rounded tree.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum LinkStyle {
    Freeform,
    #[default]
    Rounded,
    Square,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub parent: Option<String>,
    pub children: Vec<String>,
    pub text: String,
    pub note: String,
    #[cfg_attr(feature = "bindings", ts(type = "Color"))]
    pub color: Color,
    pub position: Option<Position>,
    /// Empty space above this idea among its siblings, kept where an idea
    /// was deleted so the others stay where they were.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub gap: Option<f64>,
    /// Empty space after this idea's last child, or in place of its children
    /// when it has none left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub end_gap: Option<f64>,
    /// The map this idea stands for, by its id: a map idea. It keeps its own
    /// text, note, color and children; the link only points at the other map.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub map: Option<String>,
    pub depth: usize,
}

/// A flat, ordered projection avoids recursion even for very deep documents.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub format: String,
    #[cfg_attr(feature = "bindings", ts(type = "number"))]
    pub schema_version: i64,
    pub name: String,
    /// Set only for a map that still keeps preferences in its document, from
    /// before they were the account's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub legacy: Option<crate::LegacyPreferences>,
    pub roots: Vec<String>,
    pub nodes: Vec<Node>,
}

impl ProjectView {
    /// The maps this map's ideas link to, each once, in order.
    pub fn linked_maps(&self) -> Vec<String> {
        let mut maps: Vec<String> = self
            .nodes
            .iter()
            .filter_map(|node| node.map.clone())
            .collect();
        maps.sort();
        maps.dedup();
        maps
    }
}

/// Commands are the shared application API. UI code sends intent to Rust.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Command {
    Rename {
        name: String,
    },
    CreateNode {
        parent: Option<String>,
        index: Option<usize>,
        text: String,
        #[serde(default)]
        #[cfg_attr(feature = "bindings", ts(type = "Color"))]
        color: Color,
        /// Space the new idea takes, filled first from the gap where it goes.
        #[serde(default)]
        #[cfg_attr(feature = "bindings", ts(optional))]
        fill: Option<f64>,
    },
    CreateSibling {
        id: String,
        text: String,
        #[cfg_attr(feature = "bindings", ts(type = "Color"))]
        color: Color,
        #[serde(default)]
        #[cfg_attr(feature = "bindings", ts(optional))]
        fill: Option<f64>,
    },
    ReorderNode {
        id: String,
        direction: i32,
    },
    ColorBranch {
        id: String,
        #[cfg_attr(feature = "bindings", ts(type = "Color"))]
        color: Color,
    },
    TranslateSubtree {
        id: String,
        positions: std::collections::BTreeMap<String, Position>,
        delta: Position,
    },
    MoveNode {
        id: String,
        parent: Option<String>,
        index: usize,
    },
    DeleteNode {
        id: String,
        /// Space the branch took besides its own gap, left empty in its place.
        #[serde(default)]
        #[cfg_attr(feature = "bindings", ts(optional))]
        gap: Option<f64>,
    },
    SetText {
        id: String,
        text: String,
    },
    EditText {
        id: String,
        index: usize,
        delete_count: usize,
        insert: String,
    },
    SetNote {
        id: String,
        note: String,
    },
    EditNote {
        id: String,
        index: usize,
        delete_count: usize,
        insert: String,
    },
    SetColor {
        id: String,
        #[cfg_attr(feature = "bindings", ts(type = "Color"))]
        color: Color,
    },
    SetPosition {
        id: String,
        position: Option<Position>,
    },
    SetGaps {
        id: String,
        gap: Option<f64>,
        end_gap: Option<f64>,
    },
    /// Links an idea to another map, or unlinks it with `None`.
    SetMap {
        id: String,
        map: Option<String>,
    },
    /// Drops the preferences an older map kept in its document, once they are
    /// its preferences. Not an edit: excluded from undo.
    ForgetLegacyPreferences,
    Undo,
    Redo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub created_node: Option<String>,
    pub changed: bool,
}

/// What changed in a [`ProjectView`] since the last one a reader was sent,
/// so a large map pays for what an edit touched rather than for the map.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ViewChanges {
    /// The reader starts over: `nodes` is every node and nothing else is.
    pub reset: bool,
    pub format: String,
    #[cfg_attr(feature = "bindings", ts(type = "number"))]
    pub schema_version: i64,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "bindings", ts(optional))]
    pub legacy: Option<crate::LegacyPreferences>,
    /// The top-level ideas in order; absent when no node moved, came or went.
    pub roots: Option<Vec<String>>,
    /// Nodes that are new or differ from what the reader has.
    pub nodes: Vec<Node>,
    /// Nodes the reader has that are no longer in the view.
    pub removed: Vec<String>,
}
