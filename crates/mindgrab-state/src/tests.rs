use super::*;

fn create(project: &mut Project, parent: Option<&str>, text: &str) -> String {
    project
        .apply(Command::CreateNode {
            parent: parent.map(String::from),
            index: None,
            text: text.into(),
            color: Color::BLUE,
            fill: None,
        })
        .unwrap()
        .created_node
        .unwrap()
}

fn text(project: &Project, id: &str) -> String {
    project
        .view()
        .unwrap()
        .nodes
        .into_iter()
        .find(|node| node.id == id)
        .unwrap()
        .text
}

#[test]
fn concurrent_text_edits_merge_in_both_orders_and_duplicates_are_safe() {
    let mut seed = Project::new("Offline").unwrap();
    let id = create(&mut seed, None, "middle");
    let bytes = seed.snapshot().unwrap();
    let mut left = Project::from_snapshot(&bytes).unwrap();
    let mut right = Project::from_snapshot(&bytes).unwrap();
    left.apply(Command::EditText {
        id: id.clone(),
        index: 0,
        delete_count: 0,
        insert: "left ".into(),
    })
    .unwrap();
    right
        .apply(Command::EditText {
            id: id.clone(),
            index: 6,
            delete_count: 0,
            insert: " right".into(),
        })
        .unwrap();
    let a = left.snapshot().unwrap();
    let b = right.snapshot().unwrap();
    left.merge(&b).unwrap();
    right.merge(&a).unwrap();
    left.merge(&b).unwrap();
    assert_eq!(text(&left, &id), "left middle right");
    assert_eq!(left.view().unwrap(), right.view().unwrap());
}

#[test]
fn conflicting_moves_converge_to_a_tree() {
    let mut seed = Project::new("Moves").unwrap();
    let a = create(&mut seed, None, "A");
    let b = create(&mut seed, None, "B");
    let snapshot = seed.snapshot().unwrap();
    let mut left = Project::from_snapshot(&snapshot).unwrap();
    let mut right = Project::from_snapshot(&snapshot).unwrap();
    left.apply(Command::MoveNode {
        id: a.clone(),
        parent: Some(b.clone()),
        index: 0,
    })
    .unwrap();
    right
        .apply(Command::MoveNode {
            id: b,
            parent: Some(a),
            index: 0,
        })
        .unwrap();
    let l = left.snapshot().unwrap();
    let r = right.snapshot().unwrap();
    left.merge(&r).unwrap();
    right.merge(&l).unwrap();
    assert_eq!(left.view().unwrap(), right.view().unwrap());
    assert_eq!(left.view().unwrap().nodes.len(), 2);
    assert_eq!(left.view().unwrap().roots.len(), 1);
}

#[test]
fn malformed_bytes_and_causal_gaps_are_rejected_atomically() {
    let mut seed = Project::new("Gaps").unwrap();
    let baseline = seed.snapshot().unwrap();
    let id = create(&mut seed, None, "dependency");
    let dependency = seed.snapshot().unwrap();
    let version = seed.version();
    seed.apply(Command::SetText {
        id,
        text: "dependent edit".into(),
    })
    .unwrap();
    let update = seed.updates_since(&version).unwrap();
    // A replica that holds the version takes only the new changes.
    assert!(update.len() < seed.snapshot().unwrap().len());
    let mut current = Project::from_snapshot(&dependency).unwrap();
    current.merge(&update).unwrap();
    assert_eq!(current.view().unwrap(), seed.view().unwrap());
    let mut replica = Project::from_snapshot(&baseline).unwrap();
    assert!(matches!(
        replica.merge(&update),
        Err(StateError::MissingDependencies)
    ));
    assert!(replica.merge(&[0, 1, 2]).is_err());
    assert!(replica.view().unwrap().nodes.is_empty());
    replica.merge(&seed.snapshot().unwrap()).unwrap();
    assert_eq!(replica.view().unwrap(), seed.view().unwrap());
    // Replicas, and changes from a peer new to the document, are related; a
    // map made apart under the same id is not.
    assert!(!current.unrelated(&update));
    assert!(!current.unrelated(&seed.snapshot().unwrap()));
    let mut newcomer = Project::from_snapshot(&seed.snapshot().unwrap()).unwrap();
    let before = newcomer.version();
    create(&mut newcomer, None, "From a new tab");
    let known: std::collections::BTreeMap<u64, i32> = serde_json::from_slice(&before).unwrap();
    let late = newcomer
        .doc
        .export(ExportMode::updates_owned(known.into_iter().collect()))
        .unwrap();
    assert!(!current.unrelated(&late));
    let apart = Project::new("Apart").unwrap();
    assert!(current.unrelated(&apart.snapshot().unwrap()));
    assert!(
        !Project::from_snapshot(&apart.snapshot().unwrap())
            .unwrap()
            .unrelated(&apart.snapshot().unwrap())
    );
}

/// A reader that keeps its own copy of the view from `view_changes` alone.
#[derive(Default)]
struct Reader {
    nodes: HashMap<String, Node>,
    roots: Vec<String>,
}

impl Reader {
    fn follow(&mut self, project: &Project) -> ViewChanges {
        let changes = project.view_changes().unwrap();
        if changes.reset {
            self.nodes.clear();
        }
        for id in &changes.removed {
            self.nodes.remove(id);
        }
        for node in &changes.nodes {
            self.nodes.insert(node.id.clone(), node.clone());
        }
        if let Some(roots) = &changes.roots {
            self.roots = roots.clone();
        }
        changes
    }
    /// Compared with a fresh replica, which reads the stored document
    /// without the caches under test.
    fn assert_matches(&self, project: &Project) {
        let view = Project::from_snapshot(&project.snapshot().unwrap())
            .unwrap()
            .view()
            .unwrap();
        assert_eq!(self.roots, view.roots);
        let expected: HashMap<_, _> = view
            .nodes
            .into_iter()
            .map(|node| (node.id.clone(), node))
            .collect();
        assert_eq!(self.nodes, expected);
    }
}

#[test]
fn view_changes_keep_a_reader_in_step() {
    let mut seed = Project::new("Changes").unwrap();
    let root = create(&mut seed, None, "root");
    let bytes = seed.snapshot().unwrap();
    let mut project = Project::from_snapshot(&bytes).unwrap();
    let mut other = Project::from_snapshot(&bytes).unwrap();
    let mut reader = Reader::default();
    assert!(reader.follow(&project).reset);
    reader.assert_matches(&project);

    let mut seed = 12345u64;
    let mut random = |bound: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % bound as u64) as usize
    };
    for step in 0..600 {
        let ids: Vec<String> = project
            .view()
            .unwrap()
            .nodes
            .into_iter()
            .map(|n| n.id)
            .collect();
        let id = ids[random(ids.len())].clone();
        let pick = random(13);
        let result = match pick {
            0 | 1 => project
                .apply(Command::CreateNode {
                    parent: Some(id.clone()),
                    index: None,
                    text: format!("idea {step}"),
                    color: Color::BLUE,
                    fill: None,
                })
                .map(|_| ()),
            2 | 3 => project
                .apply(Command::EditText {
                    id: id.clone(),
                    index: 0,
                    delete_count: 0,
                    insert: "x".into(),
                })
                .map(|_| ()),
            4 => project
                .apply(Command::SetNote {
                    id: id.clone(),
                    note: format!("note {step}"),
                })
                .map(|_| ()),
            5 => project
                .apply(Command::SetColor {
                    id: id.clone(),
                    color: if step % 2 == 0 {
                        Color::BLUE
                    } else {
                        Color::SLATE
                    },
                })
                .map(|_| ()),
            6 => project
                .apply(Command::SetPosition {
                    id: id.clone(),
                    position: Some(Position {
                        x: step as f64,
                        y: 1.0,
                    }),
                })
                .map(|_| ()),
            7 if id != root => project
                .apply(Command::DeleteNode {
                    id: id.clone(),
                    gap: Some(10.0),
                })
                .map(|_| ()),
            8 => {
                let target = ids[random(ids.len())].clone();
                project
                    .apply(Command::MoveNode {
                        id: id.clone(),
                        parent: Some(target),
                        index: 0,
                    })
                    .map(|_| ())
            }
            9 => project.apply(Command::Undo).map(|_| ()),
            10 => project.apply(Command::Redo).map(|_| ()),
            11 => {
                let base = project.version();
                let current = project.field(&id, false).unwrap();
                project
                    .edit_draft(&id, &base, &format!("{current}!"), current.len() + 1)
                    .map(|_| ())
            }
            _ => {
                // Another replica edits concurrently, then each takes the other's work.
                let other_ids: Vec<String> = other
                    .view()
                    .unwrap()
                    .nodes
                    .into_iter()
                    .map(|n| n.id)
                    .collect();
                let target = other_ids[random(other_ids.len())].clone();
                other
                    .apply(Command::CreateNode {
                        parent: Some(target.clone()),
                        index: Some(0),
                        text: "elsewhere".into(),
                        color: Color::BLUE,
                        fill: None,
                    })
                    .unwrap();
                other
                    .apply(Command::EditText {
                        id: target,
                        index: 0,
                        delete_count: 0,
                        insert: "o".into(),
                    })
                    .unwrap();
                project
                    .merge(&other.snapshot().unwrap())
                    .and_then(|()| other.merge(&project.snapshot().unwrap()))
            }
        };
        // Rejected commands (moving into a descendant) change nothing.
        let _ = result;
        // The index kept through the step finds what a fresh one would.
        let kept = project
            .index
            .borrow()
            .as_ref()
            .map(|index| index.ids.clone());
        project.index.replace(None);
        let _ = project.node("");
        if let Some(kept) = kept {
            assert_eq!(
                kept,
                project.index.borrow().as_ref().unwrap().ids,
                "step {step}"
            );
        }
        reader.follow(&project);
        reader.assert_matches(&project);
        // Asking again with nothing new reports nothing.
        let quiet = reader.follow(&project);
        assert!(!quiet.reset && quiet.nodes.is_empty() && quiet.removed.is_empty());
    }
    assert!(
        reader.nodes.len() > 5,
        "the map grew: {}",
        reader.nodes.len()
    );
}

#[test]
fn a_text_edit_reports_only_that_node() {
    let mut project = Project::new("One").unwrap();
    let root = create(&mut project, None, "root");
    for i in 0..50 {
        create(&mut project, Some(&root), &format!("child {i}"));
    }
    project.view_changes().unwrap();
    project
        .apply(Command::EditText {
            id: root.clone(),
            index: 4,
            delete_count: 0,
            insert: "!".into(),
        })
        .unwrap();
    let changes = project.view_changes().unwrap();
    assert!(!changes.reset);
    assert_eq!(changes.roots, None);
    assert_eq!(changes.nodes.len(), 1);
    assert_eq!(changes.nodes[0].text, "root!");
}

#[test]
fn a_stray_root_is_refused_after_the_view_was_read() {
    let mut project = Project::new("Roots").unwrap();
    create(&mut project, None, "root");
    project.view().unwrap();
    project.view_changes().unwrap();
    let other = LoroDoc::new();
    other.import(&project.snapshot().unwrap()).unwrap();
    other.get_map("stray").insert("x", 1).unwrap();
    other.commit();
    let update = other
        .export(ExportMode::updates(&project.doc.oplog_vv()))
        .unwrap();
    assert!(project.merge(&update).is_err());
    assert!(project.view().is_ok());
    assert!(project.view_changes().is_ok());
}

#[test]
fn a_node_whose_id_another_replica_changed_is_found_by_its_new_id() {
    let mut project = Project::new("Ids").unwrap();
    let first = create(&mut project, None, "first");
    let second = create(&mut project, None, "second");
    let mut reader = Reader {
        nodes: HashMap::new(),
        roots: Vec::new(),
    };
    reader.follow(&project);
    // Another replica gives the first node the second one's id.
    let other = LoroDoc::new();
    other.import(&project.snapshot().unwrap()).unwrap();
    let tree = other.get_tree("nodes");
    let node = project.node(&first).unwrap();
    tree.get_meta(node)
        .unwrap()
        .insert("id", second.as_str())
        .unwrap();
    other.commit();
    let update = other
        .export(ExportMode::updates(&project.doc.oplog_vv()))
        .unwrap();
    project.merge(&update).unwrap();
    // Its old id is gone, though the node was read under it before.
    assert!(project.field(&first, false).is_err());
    reader.follow(&project);
    reader.assert_matches(&project);
}

/// The webapp publishes each change as an update and checks the whole
/// document against `MAX_SNAPSHOT_BYTES` only once its estimate, the last
/// exact size plus four times each update and 1 KiB since, could pass it.
/// A snapshot holds what an update adds twice, as history and as state, so
/// it grows by about twice the update; here every kind of edit, on
/// compressible and incompressible text alike, stays within the estimate.
#[test]
fn a_snapshot_grows_by_at_most_four_times_an_update() {
    let mut project = Project::new("Growth").unwrap();
    let root = create(&mut project, None, "root");
    let mut seed = 99u64;
    let mut random = |bound: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % bound as u64) as usize
    };
    let mut size = project.snapshot().unwrap().len();
    for step in 0..1500 {
        let ids: Vec<String> = project
            .view()
            .unwrap()
            .nodes
            .into_iter()
            .map(|n| n.id)
            .collect();
        let id = ids[random(ids.len())].clone();
        let length = |id: &str, note: bool, project: &Project| {
            project.field(id, note).unwrap().chars().count()
        };
        // Long runs of one letter compress to almost nothing; scattered
        // CJK characters hardly compress at all.
        let count = [1, 1, 1, 5, 200, 3000][random(6)];
        let insert: String = if random(2) == 0 {
            "a".repeat(count)
        } else {
            (0..count)
                .map(|_| char::from_u32(0x4e00 + random(20_000) as u32).unwrap())
                .collect()
        };
        let before = project.version();
        let result = match random(11) {
            0 | 1 => project
                .apply(Command::CreateNode {
                    parent: Some(id.clone()),
                    index: None,
                    text: insert,
                    color: Color::BLUE,
                    fill: None,
                })
                .map(|_| ()),
            2 | 3 => {
                let index = random(length(&id, false, &project) + 1);
                project
                    .apply(Command::EditText {
                        id: id.clone(),
                        index,
                        delete_count: 0,
                        insert,
                    })
                    .map(|_| ())
            }
            4 => {
                let index = random(length(&id, true, &project) + 1);
                project
                    .apply(Command::EditNote {
                        id: id.clone(),
                        index,
                        delete_count: 0,
                        insert,
                    })
                    .map(|_| ())
            }
            5 => project
                .apply(Command::SetColor {
                    id: id.clone(),
                    color: if step % 2 == 0 {
                        Color::BLUE
                    } else {
                        Color::SLATE
                    },
                })
                .map(|_| ()),
            6 => project
                .apply(Command::SetPosition {
                    id: id.clone(),
                    position: Some(Position {
                        x: step as f64,
                        y: 2.0,
                    }),
                })
                .map(|_| ()),
            7 if id != root => project
                .apply(Command::DeleteNode {
                    id: id.clone(),
                    gap: Some(4.0),
                })
                .map(|_| ()),
            8 => {
                let target = ids[random(ids.len())].clone();
                project
                    .apply(Command::MoveNode {
                        id: id.clone(),
                        parent: Some(target),
                        index: 0,
                    })
                    .map(|_| ())
            }
            9 => project.apply(Command::Undo).map(|_| ()),
            _ => project.apply(Command::Redo).map(|_| ()),
        };
        let _ = result;
        let update = project.updates_since(&before).unwrap().len();
        let next = project.snapshot().unwrap().len();
        if next > size {
            assert!(
                next - size <= 4 * update + 1024,
                "step {step}: grew {} for an update of {update}",
                next - size
            );
        }
        size = next;
    }
}

/// That estimate is checked by the test above, not proven, so a journal row
/// could in principle take the whole document past `MAX_SNAPSHOT_BYTES`.
/// Rows of a map's own journal are restored without measuring the whole
/// again, so such a map still reopens, while the same bytes from anywhere
/// else are refused.
#[test]
fn a_journal_past_the_limit_reopens_where_a_merge_is_refused() {
    let mut project = Project::new("Journal").unwrap();
    let root = create(&mut project, None, "root");
    let first = project.snapshot().unwrap();
    let start = project.version();
    let mut seed = 7u32;
    let mut size = first.len();
    let mut ideas = 0;
    while size <= MAX_SNAPSHOT_BYTES {
        let id = create(&mut project, Some(&root), "idea");
        let note: String = (0..MAX_TEXT_UTF16)
            .map(|_| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                char::from_u32(0x4e00 + (seed >> 8) % 20_000).unwrap()
            })
            .collect();
        project
            .apply(Command::EditNote {
                id,
                index: 0,
                delete_count: 0,
                insert: note,
            })
            .unwrap();
        ideas += 1;
        size = project.doc.export(ExportMode::Snapshot).unwrap().len();
    }
    let row = project.updates_since(&start).unwrap();

    let mut merged = Project::from_snapshot(&first).unwrap();
    assert!(matches!(merged.merge(&row), Err(StateError::ResourceLimit)));
    assert_eq!(merged.view().unwrap().nodes.len(), 1);

    let mut restored = Project::from_snapshot(&first).unwrap();
    restored.restore(&row).unwrap();
    assert_eq!(restored.view().unwrap().nodes.len(), 1 + ideas);
}
