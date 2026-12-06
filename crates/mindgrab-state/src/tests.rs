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

/// Changes a node's stable id, or removes it, as another replica would.
fn merge_id(project: &mut Project, node: TreeID, id: Option<&str>) {
    let other = LoroDoc::new();
    other.import(&project.snapshot().unwrap()).unwrap();
    let meta = other.get_tree("nodes").get_meta(node).unwrap();
    match id {
        Some(id) => meta.insert("id", id).unwrap(),
        None => meta.delete("id").unwrap(),
    }
    other.commit();
    let update = other
        .export(ExportMode::updates(&project.doc.oplog_vv()))
        .unwrap();
    project.merge(&update).unwrap();
}

#[test]
fn a_shown_leaf_whose_id_another_replica_removed_leaves_the_view() {
    let mut project = Project::new("Ids").unwrap();
    let root = create(&mut project, None, "root");
    let leaf = create(&mut project, Some(&root), "leaf");
    let mut reader = Reader {
        nodes: HashMap::new(),
        roots: Vec::new(),
    };
    reader.follow(&project);
    let node = project.node(&leaf).unwrap();
    merge_id(&mut project, node, None);
    reader.follow(&project);
    reader.assert_matches(&project);
}

#[test]
fn a_hidden_duplicate_that_takes_a_shown_id_is_read_in_its_place() {
    let mut project = Project::new("Ids").unwrap();
    let shown = create(&mut project, None, "shown");
    let hidden = create(&mut project, None, "hidden");
    let last = create(&mut project, None, "last");
    let mut reader = Reader {
        nodes: HashMap::new(),
        roots: Vec::new(),
    };
    let node = project.node(&hidden).unwrap();
    // The second root takes the first one's id, so the view hides it.
    merge_id(&mut project, node, Some(&shown));
    reader.follow(&project);
    reader.assert_matches(&project);
    // Then it takes the last one's id, and comes before it.
    merge_id(&mut project, node, Some(&last));
    reader.follow(&project);
    reader.assert_matches(&project);
}
