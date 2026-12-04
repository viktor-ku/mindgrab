//! Shared Mindgrab document behavior, compiled natively and to WebAssembly.
#![doc = include_str!("../README.md")]

mod model;
mod preferences;
#[cfg(target_arch = "wasm32")]
mod wasm;

use loro::{
    CommitOptions, Container, ContainerID, ContainerTrait, ContainerType, ExportMode, Frontiers,
    ID, LoroDoc, LoroMap, LoroText, LoroTree, ToJson, TreeID, UndoManager, ValueOrContainer,
    VersionVector,
};
use loro_internal::cursor::{Cursor, Side};
pub use model::*;
pub use preferences::*;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum StateError {
    #[error("{0}")]
    Invalid(String),
    #[error("Unknown or deleted node: {0}")]
    MissingNode(String),
    #[error("The document exceeds a resource limit")]
    ResourceLimit,
    #[error("The update needs missing dependencies; send a complete snapshot")]
    MissingDependencies,
    #[error("The update is a different document under the same id")]
    UnrelatedHistory,
    #[error(transparent)]
    Loro(#[from] loro::LoroError),
    #[error(transparent)]
    Encode(#[from] loro::LoroEncodeError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, StateError>;

/// Owns the CRDT and all document rules. No DOM, HTTP, or storage dependencies.
pub struct Project {
    doc: LoroDoc,
    undo: UndoManager,
}

impl Project {
    pub fn new(name: &str) -> Result<Self> {
        validate_name(name)?;
        let doc = LoroDoc::new();
        let meta = doc.get_map("project");
        meta.insert("format", FORMAT)?;
        meta.insert("schemaVersion", SCHEMA_VERSION)?;
        meta.insert("name", name)?;
        doc.commit();
        Self::bind(doc)
    }

    pub fn from_snapshot(bytes: &[u8]) -> Result<Self> {
        check_size(bytes)?;
        let doc = LoroDoc::new();
        let status = doc.import(bytes)?;
        if status.pending.is_some() {
            return Err(StateError::MissingDependencies);
        }
        let project = Self::bind(doc)?;
        project.view()?;
        Ok(project)
    }

    fn bind(doc: LoroDoc) -> Result<Self> {
        // Jitter is configuration, not a document edit. Both targets enable it.
        doc.get_tree("nodes").enable_fractional_index(8);
        let mut undo = UndoManager::new(&doc);
        undo.add_exclude_origin_prefix("preferences");
        undo.add_exclude_origin_prefix("note-init");
        undo.add_exclude_origin_prefix("repair");
        Ok(Self { doc, undo })
    }

    pub fn snapshot(&self) -> Result<Vec<u8>> {
        let bytes = self.doc.export(ExportMode::Snapshot)?;
        check_size(&bytes)?;
        Ok(bytes)
    }

    /// A snapshot of only what the map shows now, for people it is shared with.
    /// [`Project::snapshot`] carries the whole edit history, and even a shallow
    /// Loro snapshot keeps deleted ideas with their notes, so this builds a new
    /// document from the visible view. It shares no history with the project,
    /// so a viewer replaces its copy with each one instead of merging.
    pub fn share_snapshot(&self) -> Result<Vec<u8>> {
        let view = self.view()?;
        let doc = LoroDoc::new();
        let meta = doc.get_map("project");
        // Written from the validated view, so no earlier value or stray
        // container comes along. Preferences are the owner's, not the map's:
        // viewers get its connection style beside the snapshot. An older map
        // that has not moved its own style into preferences yet still lends
        // it, so viewers see the lines its owner chose.
        meta.insert("format", FORMAT)?;
        meta.insert("schemaVersion", SCHEMA_VERSION)?;
        meta.insert("name", view.name.as_str())?;
        if let Some(links) = view.legacy.as_ref().and_then(|legacy| legacy.links) {
            meta.insert("links", loro::LoroValue::from(serde_json::to_value(links)?))?;
        }
        let tree = doc.get_tree("nodes");
        tree.enable_fractional_index(8);
        let mut created = std::collections::HashMap::new();
        // The view lists nodes parents first, each parent's children in order.
        for node in &view.nodes {
            let parent = node
                .parent
                .as_ref()
                .map(|parent| {
                    created
                        .get(parent)
                        .copied()
                        .ok_or_else(|| StateError::MissingNode(parent.clone()))
                })
                .transpose()?;
            let id = tree.create(parent)?;
            created.insert(node.id.clone(), id);
            let meta = tree.get_meta(id)?;
            meta.insert("id", node.id.clone())?;
            meta.insert("color", node.color.to_string())?;
            meta.insert_container("text", LoroText::new())?
                .insert(0, &node.text)?;
            let note = meta.ensure_mergeable_text("note")?;
            if !node.note.is_empty() {
                note.insert(0, &node.note)?;
            }
            if let Some(position) = node.position {
                meta.insert(
                    "position",
                    loro::loro_value!({"x": position.x, "y": position.y}),
                )?;
            }
            if let Some(space) = node.gap {
                meta.insert(GAP, space)?;
            }
            if let Some(space) = node.end_gap {
                meta.insert(END_GAP, space)?;
            }
            if let Some(map) = &node.map {
                meta.insert(MAP, map.as_str())?;
            }
        }
        doc.commit();
        let bytes = doc.export(ExportMode::Snapshot)?;
        check_size(&bytes)?;
        Ok(bytes)
    }

    /// Validate on a disposable replica first, so rejected input cannot mutate
    /// the accepted document or its local undo history.
    pub fn merge(&mut self, bytes: &[u8]) -> Result<()> {
        check_size(bytes)?;
        let candidate = Self::from_snapshot(&self.snapshot()?)?;
        let status = candidate.doc.import(bytes)?;
        if status.pending.is_some() {
            return Err(StateError::MissingDependencies);
        }
        candidate.view()?;
        candidate.snapshot()?;
        self.doc.import(bytes)?;
        Ok(())
    }

    pub fn version(&self) -> Vec<u8> {
        encode_version(&self.doc.oplog_vv())
    }

    /// Whether `bytes` are a whole other document: a history that stands on
    /// its own, from its first change, made by none of the peers that made
    /// this one. A replica of this document never sends such bytes, even one
    /// whose changes come from a peer new to it, as those build on changes
    /// they don't hold. They come from a different map under the same id,
    /// such as a backup of one imported on another device.
    pub fn unrelated(&self, bytes: &[u8]) -> bool {
        let mine = self.doc.oplog_vv();
        if mine.iter().all(|(_, counter)| *counter == 0) {
            return false;
        }
        let Ok(meta) = LoroDoc::decode_import_blob_meta(bytes, false) else {
            return false;
        };
        if meta
            .partial_start_vv
            .iter()
            .any(|(_, counter)| *counter > 0)
        {
            return false;
        }
        let theirs = LoroDoc::new();
        match theirs.import(bytes) {
            Ok(status) if status.pending.is_none() => {}
            _ => return false,
        }
        let peers = theirs.oplog_vv();
        peers.iter().any(|(_, counter)| *counter > 0)
            && peers
                .iter()
                .all(|(peer, _)| mine.get(peer).is_none_or(|counter| *counter == 0))
    }

    /// Names this document's version by its latest changes: `counter@peer`,
    /// sorted by peer, comma-joined. None when that exceeds [`MAX_HEAD_BYTES`].
    /// It stays a few bytes however many peers have edited the document,
    /// where [`Project::version`] grows with every one of them.
    pub fn head(&self) -> Option<String> {
        head_of(&self.doc)
    }

    /// The version, encoded as [`Project::version`] encodes it, of the replica
    /// whose [`Project::head`] this is. None unless this document holds every
    /// change it names.
    pub fn version_at(&self, head: &str) -> Option<Vec<u8>> {
        version_at(&self.doc, head).map(|version| encode_version(&version))
    }

    /// The changes this document has beyond `version`, another replica's
    /// [`Project::version`]. A peer that holds that version merges these
    /// instead of receiving the complete history again.
    pub fn updates_since(&self, version: &[u8]) -> Result<Vec<u8>> {
        let known: std::collections::BTreeMap<u64, i32> = serde_json::from_slice(version)?;
        let bytes = self
            .doc
            .export(ExportMode::updates_owned(known.into_iter().collect()))?;
        check_size(&bytes)?;
        Ok(bytes)
    }
    pub fn start_group(&mut self) -> Result<()> {
        self.undo.group_start()?;
        Ok(())
    }
    pub fn stop_group(&mut self) {
        self.undo.group_end();
    }
    pub fn clear_history(&mut self) {
        self.undo.clear();
    }
    pub fn undo_count(&self) -> usize {
        self.undo.undo_count()
    }
    pub fn redo_count(&self) -> usize {
        self.undo.redo_count()
    }

    pub fn cursor(&self, id: &str, index: usize, after: bool) -> Result<Vec<u8>> {
        self.field_cursor(id, index, after, false)
    }
    pub fn note_cursor(&self, id: &str, index: usize, after: bool) -> Result<Vec<u8>> {
        self.field_cursor(id, index, after, true)
    }
    fn field_cursor(&self, id: &str, index: usize, after: bool, note: bool) -> Result<Vec<u8>> {
        let text = self.field_text(id, note)?;
        if !text.is_attached() {
            cursor_index("", index)?;
            return Ok(Cursor::new(None, self.note_container(id)?, Side::Left, 0).encode());
        }
        let value = text.to_string();
        let index = cursor_index(&value, index)?;
        let cursor = if after {
            text.get_cursor(index, Side::Left)
        } else if index == 0 {
            Some(Cursor::new(None, text.id(), Side::Left, 0))
        } else {
            text.get_cursor(index - 1, Side::Right)
        };
        cursor
            .map(|c| c.encode())
            .ok_or_else(|| StateError::Invalid("Invalid cursor".into()))
    }
    pub fn resolve_cursor(&self, id: &str, bytes: &[u8]) -> Result<usize> {
        self.resolve_field_cursor(id, bytes, false)
    }
    pub fn resolve_note_cursor(&self, id: &str, bytes: &[u8]) -> Result<usize> {
        self.resolve_field_cursor(id, bytes, true)
    }
    fn resolve_field_cursor(&self, id: &str, bytes: &[u8], note: bool) -> Result<usize> {
        let cursor =
            Cursor::decode(bytes).map_err(|_| StateError::Invalid("Invalid cursor".into()))?;
        let text = self.field_text(id, note)?;
        let container = if text.is_attached() {
            text.id()
        } else {
            self.note_container(id)?
        };
        if cursor.container != container {
            return invalid("Cursor belongs to another text field");
        }
        if !text.is_attached() {
            return if cursor.id.is_none() {
                Ok(0)
            } else {
                invalid("Cursor no longer exists")
            };
        }
        let position = self
            .doc
            .get_cursor_pos(&cursor)
            .map_err(|_| StateError::Invalid("Cursor no longer exists".into()))?;
        // Our Rust crate uses Loro's Unicode event indexing on both targets.
        let index = position.current.pos + usize::from(position.current.side == Side::Right);
        Ok(text
            .to_string()
            .chars()
            .take(index)
            .map(char::len_utf16)
            .sum())
    }
    /// Apply a textarea edit against the exact document the user saw. Stable
    /// cursors rebase an IME draft over remote changes received while composing.
    pub fn edit_draft(&mut self, id: &str, base: &[u8], next: &str, caret: usize) -> Result<usize> {
        self.edit_field_draft(id, base, next, caret, false)
    }
    pub fn edit_note_draft(
        &mut self,
        id: &str,
        base: &[u8],
        next: &str,
        caret: usize,
    ) -> Result<usize> {
        self.edit_field_draft(id, base, next, caret, true)
    }
    fn edit_field_draft(
        &mut self,
        id: &str,
        base: &[u8],
        next: &str,
        caret: usize,
        note: bool,
    ) -> Result<usize> {
        let source = Self::from_snapshot(base)?;
        let old = source.field_text(id, note)?.to_string();
        let (index, delete, insert) = text_diff(&old, next, Some(caret));
        let start =
            self.resolve_field_cursor(id, &source.field_cursor(id, index, true, note)?, note)?;
        let end = if delete == 0 {
            start
        } else {
            self.resolve_field_cursor(
                id,
                &source.field_cursor(id, index + delete, false, note)?,
                note,
            )?
        };
        let inserted = insert.encode_utf16().count();
        self.apply(if note {
            Command::EditNote {
                id: id.into(),
                index: start,
                delete_count: end.saturating_sub(start),
                insert,
            }
        } else {
            Command::EditText {
                id: id.into(),
                index: start,
                delete_count: end.saturating_sub(start),
                insert,
            }
        })?;
        Ok(start + inserted)
    }

    pub fn can_undo(&self) -> bool {
        self.undo.can_undo()
    }
    pub fn can_redo(&self) -> bool {
        self.undo.can_redo()
    }

    pub fn apply_json(&mut self, command: &str) -> Result<CommandResult> {
        self.apply(serde_json::from_str(command)?)
    }

    pub fn apply(&mut self, command: Command) -> Result<CommandResult> {
        let before = self.doc.oplog_vv();
        let tree = self.tree();
        let mut created_node = None;
        let mut origin = "command";
        match command {
            Command::Rename { name } => {
                validate_name(&name)?;
                let meta = self.doc.get_map("project");
                if meta.get_deep_value().to_json_value()["name"] != name {
                    meta.insert("name", name)?;
                }
            }
            Command::CreateNode {
                parent,
                index,
                text,
                color,
                fill,
            } => {
                validate_text(&text)?;
                // Counting live nodes walks every tombstone, so only do it once the
                // total including tombstones reaches the limit.
                if tree.nodes().len() >= MAX_NODES && live_nodes(&tree).len() >= MAX_NODES {
                    return Err(StateError::ResourceLimit);
                }
                let parent = self.parent(parent.as_deref())?;
                let count = tree.children(parent).unwrap_or_default().len();
                let index = index.unwrap_or(count);
                if index > count {
                    return invalid("The insertion index is outside the siblings");
                }
                if let Some(space) = fill {
                    validate_gap(space)?;
                    self.fill_gap(parent, index, space)?;
                }
                let id = tree.create_at(parent, index)?;
                let meta = tree.get_meta(id)?;
                meta.insert("id", id.to_string())?;
                meta.insert("color", color.to_string())?;
                meta.insert_container("text", LoroText::new())?
                    .insert(0, &text)?;
                // Activate the note with the node, inside the same undoable change.
                // Lazy activation on a later edit needs its own commit, which would
                // split an undo group that also contains other edits (a paste).
                meta.ensure_mergeable_text("note")?;
                created_node = Some(id.to_string());
            }
            Command::CreateSibling {
                id,
                text,
                color,
                fill,
            } => {
                let id = self.node(&id)?;
                let parent = tree.parent(id).and_then(|p| p.tree_id());
                let siblings = tree.children(parent).unwrap_or_default();
                let index = siblings.iter().position(|n| *n == id).unwrap() + 1;
                return self.apply(Command::CreateNode {
                    parent: parent.map(|p| self.stable_id(p)).transpose()?,
                    index: Some(index),
                    text,
                    color,
                    fill,
                });
            }
            Command::ReorderNode { id, direction } => {
                if direction != -1 && direction != 1 {
                    return invalid("Invalid reorder direction");
                }
                let node = self.node(&id)?;
                let parent = tree.parent(node).and_then(|p| p.tree_id());
                let siblings = tree.children(parent).unwrap_or_default();
                let index =
                    siblings.iter().position(|n| *n == node).unwrap() as i64 + i64::from(direction);
                if index < 0 || index >= siblings.len() as i64 {
                    return Ok(CommandResult {
                        created_node: None,
                        changed: false,
                    });
                }
                return self.apply(Command::MoveNode {
                    id,
                    parent: parent.map(|p| self.stable_id(p)).transpose()?,
                    index: index as usize,
                });
            }
            Command::ColorBranch { id, color } => {
                for node in self.subtree(&id)? {
                    if self.node_data(node)?.1 != color {
                        tree.get_meta(node)?.insert("color", color.to_string())?;
                    }
                }
            }
            Command::TranslateSubtree {
                id,
                positions,
                delta,
            } => {
                validate_position(delta)?;
                let changes: Vec<_> = self
                    .subtree(&id)?
                    .into_iter()
                    .filter_map(|node| {
                        positions.get(&self.stable_id(node).unwrap()).map(|p| {
                            (
                                node,
                                Position {
                                    x: p.x + delta.x,
                                    y: p.y + delta.y,
                                },
                            )
                        })
                    })
                    .collect();
                for (_, position) in &changes {
                    validate_position(*position)?;
                }
                for (node, position) in changes {
                    tree.get_meta(node)?.insert(
                        "position",
                        loro::loro_value!({"x": position.x, "y": position.y}),
                    )?;
                }
            }
            Command::MoveNode { id, parent, index } => {
                let id = self.node(&id)?;
                let parent = self.parent(parent.as_deref())?;
                let mut cursor = parent;
                while let Some(ancestor) = cursor {
                    if ancestor == id {
                        return invalid("A node cannot move beneath itself or its descendants");
                    }
                    cursor = tree.parent(ancestor).and_then(|p| p.tree_id());
                }
                let siblings = tree.children(parent).unwrap_or_default();
                let remaining = siblings.iter().filter(|sibling| **sibling != id).count();
                if index > remaining {
                    return invalid("The move index is outside the siblings");
                }
                if tree.parent(id).and_then(|p| p.tree_id()) != parent
                    || siblings.iter().position(|n| *n == id) != Some(index)
                {
                    // The space above it stays where it was.
                    self.leave_gap(id, 0.0)?;
                    tree.mov_to(id, parent, index)?;
                }
            }
            Command::DeleteNode { id, gap } => {
                let id = self.node(&id)?;
                if let Some(space) = gap {
                    validate_gap(space)?;
                    self.leave_gap(id, space)?;
                }
                tree.delete(id)?;
            }
            Command::SetText { id, text } => {
                validate_text(&text)?;
                let shared = self.text(&id)?;
                // Compute the smallest contiguous replacement in Rust. Unicode
                // scalar boundaries prevent splitting a browser UTF-16 surrogate.
                let current = shared.to_string();
                let (start, delete, insert) = text_diff(&current, &text, None);
                edit_text(&shared, start, delete, &insert)?;
            }
            Command::EditText {
                id,
                index,
                delete_count,
                insert,
            } => {
                edit_text(&self.text(&id)?, index, delete_count, &insert)?;
            }
            Command::SetNote { id, note } => {
                validate_text(&note)?;
                let current = self.field_text(&id, true)?.to_string();
                let (index, delete, insert) = text_diff(&current, &note, None);
                self.edit_note(&id, index, delete, &insert)?;
            }
            Command::EditNote {
                id,
                index,
                delete_count,
                insert,
            } => {
                self.edit_note(&id, index, delete_count, &insert)?;
            }
            Command::SetColor { id, color } => {
                let node = self.node(&id)?;
                if self.node_data(node)?.1 != color {
                    tree.get_meta(node)?.insert("color", color.to_string())?;
                }
            }
            Command::SetPosition { id, position } => {
                let meta = tree.get_meta(self.node(&id)?)?;
                if let Some(position) = position {
                    validate_position(position)?;
                    meta.insert(
                        "position",
                        loro::loro_value!({"x": position.x, "y": position.y}),
                    )?;
                } else {
                    meta.delete("position")?;
                }
            }
            Command::SetGaps { id, gap, end_gap } => {
                let node = self.node(&id)?;
                for space in [gap, end_gap].into_iter().flatten() {
                    validate_gap(space)?;
                }
                self.set_gap(node, GAP, gap.unwrap_or(0.0))?;
                self.set_gap(node, END_GAP, end_gap.unwrap_or(0.0))?;
            }
            Command::SetMap { id, map } => {
                let node = self.node(&id)?;
                let meta = tree.get_meta(node)?;
                if self.map_link(node)? != map {
                    match map {
                        Some(map) => {
                            validate_map_id(&map)?;
                            meta.insert(MAP, map)?;
                        }
                        None => {
                            meta.delete(MAP)?;
                        }
                    }
                }
            }
            Command::ForgetLegacyPreferences => {
                origin = "preferences";
                let meta = self.doc.get_map("project");
                for key in LEGACY_PREFERENCES {
                    if meta.get(key).is_some() {
                        meta.delete(key)?;
                    }
                }
            }
            Command::Undo => {
                self.undo.undo()?;
                self.remove_blank_nodes()?;
            }
            Command::Redo => {
                self.undo.redo()?;
                self.remove_blank_nodes()?;
            }
        }
        self.doc.commit_with(CommitOptions::new().origin(origin));
        Ok(CommandResult {
            created_node,
            changed: before != self.doc.oplog_vv(),
        })
    }

    /// Validate stored types, including hidden/deleted nodes, then produce the
    /// visible tree in sibling order. Loro owns concurrent move/cycle resolution.
    pub fn view(&self) -> Result<ProjectView> {
        let roots = self.doc.get_value().to_json_value();
        let root = roots
            .as_object()
            .ok_or_else(|| StateError::Invalid("Expected document roots".into()))?;
        if root.keys().any(|key| key != "project" && key != "nodes") {
            return invalid("Unexpected document root");
        }
        if !matches!(
            self.doc.get_by_str_path("project"),
            Some(ValueOrContainer::Container(Container::Map(_)))
        ) {
            return invalid("Expected project metadata map");
        }
        if root.contains_key("nodes")
            && !matches!(
                self.doc.get_by_str_path("nodes"),
                Some(ValueOrContainer::Container(Container::Tree(_)))
            )
        {
            return invalid("Expected a movable node tree");
        }
        let meta = self.doc.get_map("project").get_deep_value().to_json_value();
        let fields = meta
            .as_object()
            .ok_or_else(|| StateError::Invalid("Expected metadata".into()))?;
        let required = ["format", "schemaVersion", "name"];
        const OPTIONAL: [&str; 3] = LEGACY_PREFERENCES;
        if required.iter().any(|key| !fields.contains_key(*key))
            || fields
                .keys()
                .any(|key| !required.contains(&key.as_str()) && !OPTIONAL.contains(&key.as_str()))
        {
            return invalid("Unexpected project metadata");
        }
        if meta["format"] != FORMAT || meta["schemaVersion"] != SCHEMA_VERSION {
            return invalid("Unsupported document format or schema version");
        }
        let name = meta["name"]
            .as_str()
            .ok_or_else(|| StateError::Invalid("Expected project name".into()))?;
        validate_name(name)?;
        // Where a map was saved is a preference now; what older maps say is
        // left unread.
        if fields.contains_key("saving") {
            serde_json::from_value::<LegacySaving>(meta["saving"].clone())?;
        }
        let colors = match fields.get("colors") {
            Some(value) => {
                let colors: ColorPreferences = serde_json::from_value(value.clone())?;
                validate_colors(&colors)?;
                Some(colors)
            }
            None => None,
        };
        let links: Option<LinkStyle> = match fields.get("links") {
            Some(value) => Some(serde_json::from_value(value.clone())?),
            None => None,
        };
        // Any of them, saving included, is still to be forgotten.
        let legacy = LEGACY_PREFERENCES
            .iter()
            .any(|key| fields.contains_key(*key))
            .then_some(LegacyPreferences { colors, links });
        let tree = self.tree();
        if live_nodes(&tree).len() > MAX_NODES {
            return Err(StateError::ResourceLimit);
        }
        for id in tree.nodes() {
            // Undo can recreate a node without its data: as an empty tombstone
            // after a step that created and deleted it, or as a live leaf when
            // it moves a node another replica deleted. Neither has content.
            if self.is_blank(id)? {
                continue;
            }
            self.node_data(id)?;
        }
        let root_ids = tree.roots();
        let mut pending: Vec<(TreeID, usize)> = root_ids.iter().rev().map(|id| (*id, 0)).collect();
        let mut nodes = Vec::new();
        let mut seen = std::collections::HashSet::new();
        while let Some((id, depth)) = pending.pop() {
            if self.is_blank(id)? {
                continue;
            }
            let stable = self.stable_id(id)?;
            // Concurrent undo can recreate the same application node twice.
            // Choose the first visible branch in Loro's deterministic order.
            if !seen.insert(stable.clone()) {
                continue;
            }
            let (text, color, position) = self.node_data(id)?;
            let children = tree.children(id).unwrap_or_default();
            pending.extend(children.iter().rev().map(|child| (*child, depth + 1)));
            let note = self.note_data(id)?;
            let (gap, end_gap) = self.gaps(id)?;
            let map = self.map_link(id)?;
            nodes.push(Node {
                id: stable,
                parent: tree
                    .parent(id)
                    .and_then(|p| p.tree_id())
                    .map(|id| self.stable_id(id))
                    .transpose()?,
                children: Vec::new(),
                text,
                note,
                color,
                position,
                gap,
                end_gap,
                map,
                depth,
            });
        }
        let indices: std::collections::HashMap<_, _> = nodes
            .iter()
            .enumerate()
            .map(|(index, node)| (node.id.clone(), index))
            .collect();
        let edges: Vec<_> = nodes
            .iter()
            .filter_map(|node| {
                node.parent
                    .as_ref()
                    .map(|parent| (parent.clone(), node.id.clone()))
            })
            .collect();
        for (parent, child) in edges {
            if let Some(index) = indices.get(&parent) {
                nodes[*index].children.push(child);
            }
        }
        let roots = nodes
            .iter()
            .filter(|node| node.parent.is_none())
            .map(|node| node.id.clone())
            .collect();
        Ok(ProjectView {
            format: FORMAT.into(),
            schema_version: SCHEMA_VERSION,
            name: name.into(),
            legacy,
            roots,
            nodes,
        })
    }

    /// A childless node without a stable id, which undo can leave behind when
    /// it recreates a deleted node with none or only part of its data (say,
    /// just an older color). It has no identity or text a person could see.
    fn is_blank(&self, id: TreeID) -> Result<bool> {
        let tree = self.tree();
        Ok(tree.get_meta(id)?.get("id").is_none()
            && (tree.is_node_deleted(&id)?
                || tree.children(Some(id)).unwrap_or_default().is_empty()))
    }

    /// Deletes live blank nodes an undo or redo just recreated, in a commit
    /// excluded from undo history; they carry nothing a person could see.
    fn remove_blank_nodes(&mut self) -> Result<()> {
        let tree = self.tree();
        let blank: Vec<TreeID> = live_nodes(&tree)
            .into_iter()
            .filter(|id| self.is_blank(*id).unwrap_or(false))
            .collect();
        if blank.is_empty() {
            return Ok(());
        }
        self.doc.commit();
        for id in blank {
            tree.delete(id)?;
        }
        self.doc.commit_with(CommitOptions::new().origin("repair"));
        Ok(())
    }

    fn node_data(&self, id: TreeID) -> Result<(String, Color, Option<Position>)> {
        let meta = self.tree().get_meta(id)?;
        let value = meta.get_deep_value().to_json_value();
        let fields = value
            .as_object()
            .ok_or_else(|| StateError::Invalid("Expected node metadata".into()))?;
        if fields.keys().any(|key| {
            !["id", "text", "note", "color", "position", GAP, END_GAP, MAP].contains(&key.as_str())
        }) {
            return invalid("Unexpected node metadata");
        }
        self.stable_id(id)?;
        let text = shared_text(&meta)?.to_string();
        validate_text(&text)?;
        validate_text(&self.note_data(id)?)?;
        let color: Color = serde_json::from_value(value["color"].clone())?;
        let position: Option<Position> = value
            .get("position")
            .cloned()
            .map(serde_json::from_value)
            .transpose()?;
        if let Some(position) = position {
            validate_position(position)?;
        }
        self.gaps(id)?;
        self.map_link(id)?;
        Ok((text, color, position))
    }

    /// The map a node links to, if it is a map idea.
    fn map_link(&self, id: TreeID) -> Result<Option<String>> {
        match self.tree().get_meta(id)?.get(MAP) {
            None => Ok(None),
            Some(ValueOrContainer::Value(loro::LoroValue::String(map))) => {
                validate_map_id(&map)?;
                Ok(Some(map.to_string()))
            }
            Some(_) => invalid("Expected a map id"),
        }
    }

    /// A node's gap above it and its end gap, each absent when there is none.
    fn gaps(&self, id: TreeID) -> Result<(Option<f64>, Option<f64>)> {
        let meta = self.tree().get_meta(id)?;
        let read = |key| -> Result<Option<f64>> {
            let Some(value) = meta.get(key) else {
                return Ok(None);
            };
            let space = match value {
                ValueOrContainer::Value(loro::LoroValue::Double(space)) => space,
                ValueOrContainer::Value(loro::LoroValue::I64(space)) => space as f64,
                _ => return invalid("Expected a numeric gap"),
            };
            validate_gap(space)?;
            Ok(Some(space))
        };
        Ok((read(GAP)?, read(END_GAP)?))
    }
    fn set_gap(&self, id: TreeID, key: &str, space: f64) -> Result<()> {
        // Sums of stored gaps stay finite, and capping them keeps them valid.
        let space = space.min(MAX_GAP);
        let meta = self.tree().get_meta(id)?;
        let current = meta.get(key).is_some();
        if space > MIN_GAP {
            meta.insert(key, space)?;
        } else if current {
            meta.delete(key)?;
        }
        Ok(())
    }
    /// Keeps the space a node holds among its siblings, `space` plus its own
    /// gap, empty when it leaves: above its next sibling, else after its
    /// parent's last child. A last top-level idea has nothing below to keep.
    fn leave_gap(&self, id: TreeID, space: f64) -> Result<()> {
        let tree = self.tree();
        let space = space + self.gaps(id)?.0.unwrap_or(0.0);
        self.set_gap(id, GAP, 0.0)?;
        let parent = tree.parent(id).and_then(|p| p.tree_id());
        let siblings = tree.children(parent).unwrap_or_default();
        let index = siblings.iter().position(|n| *n == id).unwrap_or(0);
        let (holder, key) = match (siblings.get(index + 1), parent) {
            (Some(next), _) => (*next, GAP),
            (None, Some(parent)) => (parent, END_GAP),
            (None, None) => return Ok(()),
        };
        let gaps = self.gaps(holder)?;
        let current = if key == GAP { gaps.0 } else { gaps.1 };
        self.set_gap(holder, key, current.unwrap_or(0.0) + space)
    }
    /// A new idea at `index` takes up to `space` from the gap at that place,
    /// so adding where an idea was deleted fills its space instead of moving
    /// the ideas around it.
    fn fill_gap(&self, parent: Option<TreeID>, index: usize, space: f64) -> Result<()> {
        let siblings = self.tree().children(parent).unwrap_or_default();
        let (holder, key) = match (siblings.get(index), parent) {
            (Some(next), _) => (*next, GAP),
            (None, Some(parent)) => (parent, END_GAP),
            (None, None) => return Ok(()),
        };
        let gaps = self.gaps(holder)?;
        match if key == GAP { gaps.0 } else { gaps.1 } {
            Some(current) => self.set_gap(holder, key, (current - space).max(0.0)),
            None => Ok(()),
        }
    }

    fn subtree(&self, id: &str) -> Result<Vec<TreeID>> {
        let mut nodes = vec![self.node(id)?];
        let mut index = 0;
        while index < nodes.len() {
            nodes.extend(self.tree().children(nodes[index]).unwrap_or_default());
            index += 1;
        }
        Ok(nodes)
    }

    fn tree(&self) -> LoroTree {
        self.doc.get_tree("nodes")
    }
    fn stable_id(&self, id: TreeID) -> Result<String> {
        let value = self.tree().get_meta(id)?.get_deep_value().to_json_value();
        let stable = value["id"]
            .as_str()
            .ok_or_else(|| StateError::Invalid("Missing stable node ID".into()))?;
        TreeID::try_from(stable)
            .map_err(|_| StateError::Invalid("Invalid stable node ID".into()))?;
        Ok(stable.into())
    }
    fn node(&self, value: &str) -> Result<TreeID> {
        let tree = self.tree();
        let mut pending = tree.roots();
        pending.reverse();
        let mut seen = std::collections::HashSet::new();
        while let Some(node) = pending.pop() {
            let stable = self.stable_id(node)?;
            if !seen.insert(stable.clone()) {
                continue;
            }
            if stable == value {
                return Ok(node);
            }
            pending.extend(tree.children(node).unwrap_or_default().iter().rev());
        }
        Err(StateError::MissingNode(value.into()))
    }
    fn parent(&self, value: Option<&str>) -> Result<Option<TreeID>> {
        value.map(|value| self.node(value)).transpose()
    }
    fn note_data(&self, id: TreeID) -> Result<String> {
        let meta = self.tree().get_meta(id)?;
        match meta.get("note") {
            None => Ok(String::new()),
            Some(ValueOrContainer::Container(Container::Text(text))) => Ok(text.to_string()),
            _ => invalid("Expected shared node note"),
        }
    }
    fn field_text(&self, id: &str, note: bool) -> Result<LoroText> {
        if !note {
            return self.text(id);
        }
        let meta = self.tree().get_meta(self.node(id)?)?;
        match meta.get("note") {
            Some(ValueOrContainer::Container(Container::Text(text))) => Ok(text),
            // A detached empty value keeps reads and no-op edits read-only.
            None => Ok(LoroText::new()),
            _ => invalid("Expected shared node note"),
        }
    }
    fn note_container(&self, id: &str) -> Result<ContainerID> {
        let meta = self.tree().get_meta(self.node(id)?)?;
        Ok(ContainerID::new_mergeable(
            &meta.id(),
            "note",
            ContainerType::Text,
        ))
    }
    fn edit_note(&self, id: &str, index: usize, delete: usize, insert: &str) -> Result<()> {
        let text = self.field_text(id, true)?;
        if !text_edit_changed(&text.to_string(), index, delete, insert)? {
            return Ok(());
        }
        // Deterministic identity preserves concurrent first edits on old nodes.
        let meta = self.tree().get_meta(self.node(id)?)?;
        let text = match meta.get("note") {
            Some(ValueOrContainer::Container(Container::Text(text))) => text,
            _ => {
                // Only nodes created before notes existed get here; new nodes
                // activate their note on creation. The separate commit ends any
                // undo group in progress, so callers edit notes in their own step.
                let text = meta.ensure_mergeable_text("note")?;
                // Keep activation when content is undone. Undoing/recreating a
                // mergeable map reference can hide remote edits or duplicate
                // restored content. Only the following text delta is undoable.
                self.doc
                    .commit_with(CommitOptions::new().origin("note-init"));
                text
            }
        };
        edit_text(&text, index, delete, insert)
    }
    fn text(&self, value: &str) -> Result<LoroText> {
        shared_text(&self.tree().get_meta(self.node(value)?)?)
    }
}

/// What a stored snapshot sends a replica, from [`outgoing`].
#[derive(Debug)]
pub struct Outgoing {
    /// The stored document's head; None when it cannot be named.
    pub head: Option<String>,
    /// Some(empty): the replica lacks nothing. Some(bytes): what it lacks.
    /// None: send the complete snapshot.
    pub updates: Option<Vec<u8>>,
}

/// What a stored snapshot sends a replica that holds `since`, a
/// [`Project::head`]. The snapshot was validated when it was stored, so this
/// reads its history only, without building the view or an undo history.
pub fn outgoing(snapshot: &[u8], since: &str) -> Result<Outgoing> {
    check_size(snapshot)?;
    let doc = LoroDoc::new();
    if doc.import(snapshot)?.pending.is_some() {
        return Err(StateError::MissingDependencies);
    }
    let Some(head) = head_of(&doc) else {
        return Ok(Outgoing {
            head: None,
            updates: None,
        });
    };
    let updates = match version_at(&doc, since) {
        None => None,
        // Compared as versions: exporting nothing still takes a few bytes.
        Some(version) if version == doc.oplog_vv() => Some(Vec::new()),
        Some(version) => {
            let bytes = doc.export(ExportMode::updates_owned(version))?;
            // An early `since` in a long history can need more than the
            // snapshot itself.
            (bytes.len() < snapshot.len()).then_some(bytes)
        }
    };
    Ok(Outgoing {
        head: Some(head),
        updates,
    })
}

fn encode_version(version: &VersionVector) -> Vec<u8> {
    let ordered: std::collections::BTreeMap<_, _> = version
        .iter()
        .map(|(peer, counter)| (*peer, *counter))
        .collect();
    serde_json::to_vec(&ordered).expect("integer version vector")
}

/// None for a document without changes too: an empty head means no document.
fn head_of(doc: &LoroDoc) -> Option<String> {
    let mut ids: Vec<ID> = doc.oplog_frontiers().iter().collect();
    ids.sort_unstable_by_key(|id| id.peer);
    let head = ids
        .iter()
        .map(|id| format!("{}@{}", id.counter, id.peer))
        .collect::<Vec<_>>()
        .join(",");
    (!head.is_empty() && head.len() <= MAX_HEAD_BYTES).then_some(head)
}

fn version_at(doc: &LoroDoc, head: &str) -> Option<VersionVector> {
    // The usual question is about the current head, which needs no walk
    // through the history.
    if head_of(doc).as_deref() == Some(head) {
        return Some(doc.oplog_vv());
    }
    let ids = parse_head(head)?;
    let held = doc.oplog_vv();
    // Only ids the document holds go on to its history. Loro panics there on
    // a negative counter and leaves the document unusable.
    if !ids.iter().all(|id| held.includes_id(*id)) {
        return None;
    }
    doc.frontiers_to_vv(&ids.into_iter().collect::<Frontiers>())
}

/// Reads only what [`head_of`] writes: digits around one `@`, joined by single
/// commas. No signs or spaces, so no id can carry a negative counter.
fn parse_head(head: &str) -> Option<Vec<ID>> {
    if head.len() > MAX_HEAD_BYTES {
        return None;
    }
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    head.split(',')
        .map(|id| {
            let (counter, peer) = id.split_once('@')?;
            if !digits(counter) || !digits(peer) {
                return None;
            }
            Some(ID::new(peer.parse().ok()?, counter.parse().ok()?))
        })
        .collect()
}

/// Nodes that are not deleted. Loro keeps deleted nodes as tombstones, so
/// limits on map size must not count them or a long-lived map would fill up.
fn live_nodes(tree: &LoroTree) -> Vec<TreeID> {
    tree.nodes()
        .into_iter()
        .filter(|id| !tree.is_node_deleted(id).unwrap_or(true))
        .collect()
}

fn shared_text(meta: &LoroMap) -> Result<LoroText> {
    match meta.get("text") {
        Some(ValueOrContainer::Container(Container::Text(text))) => Ok(text),
        _ => invalid("Expected shared node text"),
    }
}
fn invalid<T>(message: &str) -> Result<T> {
    Err(StateError::Invalid(message.into()))
}
fn check_size(bytes: &[u8]) -> Result<()> {
    if bytes.len() > MAX_SNAPSHOT_BYTES {
        Err(StateError::ResourceLimit)
    } else {
        Ok(())
    }
}
fn validate_name(name: &str) -> Result<()> {
    if name.trim().is_empty() {
        return invalid("Project name cannot be blank");
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(StateError::ResourceLimit);
    }
    Ok(())
}
fn validate_text(text: &str) -> Result<()> {
    if text.encode_utf16().count() > MAX_TEXT_UTF16 {
        Err(StateError::ResourceLimit)
    } else {
        Ok(())
    }
}
const GAP: &str = "gap";
const MAP: &str = "map";

/// A map's id: a lowercase UUID, as the app makes them.
/// A map id is a lowercase RFC 9562 UUID, the same rule the webapp's
/// `isProjectId` applies, so every link a map keeps survives copies and
/// backups.
fn validate_map_id(map: &str) -> Result<()> {
    let bytes = map.as_bytes();
    let valid = bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            // The version, 1 to 8.
            14 => (b'1'..=b'8').contains(byte),
            // The variant.
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
        });
    if valid {
        Ok(())
    } else {
        invalid("Invalid map id")
    }
}
const END_GAP: &str = "endGap";
/// Gaps this small are rounding left over from filling one, not space.
const MIN_GAP: f64 = 1e-6;
fn validate_gap(space: f64) -> Result<()> {
    if (0.0..=MAX_GAP).contains(&space) {
        Ok(())
    } else {
        invalid("A gap must be a non-negative size of at most MAX_GAP")
    }
}
fn validate_position(position: Position) -> Result<()> {
    if position.x.is_finite() && position.y.is_finite() {
        Ok(())
    } else {
        invalid("Position must contain finite coordinates")
    }
}
fn text_edit_changed(current: &str, index: usize, delete: usize, insert: &str) -> Result<bool> {
    let end = index
        .checked_add(delete)
        .ok_or_else(|| StateError::Invalid("Invalid text range".into()))?;
    let mut boundaries = std::collections::HashSet::from([0]);
    let mut length = 0;
    for ch in current.chars() {
        length += ch.len_utf16();
        boundaries.insert(length);
    }
    if !boundaries.contains(&index) || !boundaries.contains(&end) {
        return invalid("Text range must be on UTF-16 character boundaries");
    }
    if length - delete + insert.encode_utf16().count() > MAX_TEXT_UTF16 {
        return Err(StateError::ResourceLimit);
    }
    if current
        .encode_utf16()
        .skip(index)
        .take(delete)
        .eq(insert.encode_utf16())
    {
        return Ok(false);
    }
    Ok(true)
}
fn edit_text(text: &LoroText, index: usize, delete: usize, insert: &str) -> Result<()> {
    if !text_edit_changed(&text.to_string(), index, delete, insert)? {
        return Ok(());
    }
    if delete > 0 {
        text.delete_utf16(index, delete)?;
    }
    if !insert.is_empty() {
        text.insert_utf16(index, insert)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;

fn cursor_index(value: &str, index: usize) -> Result<usize> {
    let mut offset = 0;
    let mut scalars = 0;
    for character in value.chars() {
        if offset == index {
            break;
        }
        offset += character.len_utf16();
        scalars += 1;
    }
    if offset != index {
        return invalid("Cursor splits a surrogate or exceeds the text");
    }
    Ok(scalars)
}

fn text_diff(old: &str, new: &str, caret: Option<usize>) -> (usize, usize, String) {
    let old: Vec<char> = old.chars().collect();
    let new: Vec<char> = new.chars().collect();
    let mut prefix = 0;
    let mut suffix = 0;
    if let Some(caret) = caret {
        let limit = new
            .iter()
            .map(|c| c.len_utf16())
            .sum::<usize>()
            .saturating_sub(caret);
        let mut units = 0;
        while suffix < old.len().min(new.len())
            && old[old.len() - suffix - 1] == new[new.len() - suffix - 1]
            && units + new[new.len() - suffix - 1].len_utf16() <= limit
        {
            units += new[new.len() - suffix - 1].len_utf16();
            suffix += 1;
        }
    }
    while prefix < old.len().min(new.len()) - suffix && old[prefix] == new[prefix] {
        prefix += 1;
    }
    if caret.is_none() {
        while suffix < old.len().min(new.len()) - prefix
            && old[old.len() - suffix - 1] == new[new.len() - suffix - 1]
        {
            suffix += 1;
        }
    }
    (
        old[..prefix].iter().map(|c| c.len_utf16()).sum(),
        old[prefix..old.len() - suffix]
            .iter()
            .map(|c| c.len_utf16())
            .sum(),
        new[prefix..new.len() - suffix].iter().collect(),
    )
}

/// The project metadata keys where older maps kept their colors, connection
/// style and where they were saved.
const LEGACY_PREFERENCES: [&str; 3] = ["colors", "links", "saving"];

/// Where an older map was saved, still checked so a damaged one is refused.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
struct LegacySaving {
    local: bool,
    cloud: bool,
}

/// Quick colors and the new-idea color are white or shades, each once.
fn validate_colors(colors: &ColorPreferences) -> Result<()> {
    Preference::QuickColors(colors.quick.clone()).validate()?;
    Preference::NewIdeaColor(colors.new_ideas).validate()
}
