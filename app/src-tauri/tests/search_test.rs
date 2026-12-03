use app_lib::search::{search_in_dir_inner as search_in_dir, search_in_dir_scoped, MatchOptions, SearchHit};
use std::fs;
use tempfile::TempDir;

fn fixture() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(
        root.join("search_test.md"),
        "# Search Test\n\nThe needle in the haystack.\nNothing here.\n",
    )
    .unwrap();
    fs::write(
        root.join("other.md"),
        "Some other note. The needle pops up again.\n",
    )
    .unwrap();
    fs::write(
        root.join("notes.txt"),
        "plain text. needle should be findable here too.\n",
    )
    .unwrap();
    fs::write(root.join("binary.png"), b"fake png bytes").unwrap();
    dir
}

#[test]
fn finds_needle_across_files() {
    let dir = fixture();
    let hits: Vec<SearchHit> =
        search_in_dir(dir.path().to_string_lossy().into_owned(), "needle".to_string(), 100).unwrap();
    println!("hits: {:#?}", hits);
    assert!(hits.len() >= 3, "expected >=3 hits, got {}", hits.len());
    assert!(hits.iter().any(|h| h.file.ends_with("search_test.md")));
    assert!(hits.iter().any(|h| h.file.ends_with("other.md")));
    assert!(hits.iter().any(|h| h.file.ends_with("notes.txt")));
}

#[test]
fn case_insensitive() {
    let dir = fixture();
    let hits = search_in_dir(
        dir.path().to_string_lossy().into_owned(),
        "NEEDLE".to_string(),
        100,
    )
    .unwrap();
    assert!(hits.len() >= 3);
}

#[test]
fn empty_query_returns_empty() {
    let dir = fixture();
    let hits = search_in_dir(
        dir.path().to_string_lossy().into_owned(),
        "".to_string(),
        100,
    )
    .unwrap();
    assert_eq!(hits.len(), 0);
}

#[test]
fn respects_max_results() {
    let dir = fixture();
    let hits = search_in_dir(
        dir.path().to_string_lossy().into_owned(),
        "the".to_string(),
        2,
    )
    .unwrap();
    assert!(hits.len() <= 2);
}

/// C10: the outcome must say out loud when the walk stopped early at the
/// cap — the frontend shows "list capped, replace-all covers more" based on
/// this flag. "the" matches well past 2 lines across the fixture files.
#[test]
fn truncated_flag_set_when_cap_binds() {
    let dir = fixture();
    let outcome = search_in_dir_scoped(
        dir.path().to_string_lossy().into_owned(),
        "the".to_string(),
        2,
        &MatchOptions::default(),
        None,
    )
    .unwrap();
    assert_eq!(outcome.hits.len(), 2);
    assert!(outcome.truncated, "cap bound with files left uninspected");
}

/// And equally important: a walk that ends with the cap NOT binding must
/// not flag truncation — otherwise every query would read as "incomplete".
#[test]
fn truncated_flag_clear_below_cap() {
    let dir = fixture();
    let outcome = search_in_dir_scoped(
        dir.path().to_string_lossy().into_owned(),
        "needle".to_string(),
        100,
        &MatchOptions::default(),
        None,
    )
    .unwrap();
    assert!(outcome.hits.len() >= 3, "fixture has >=3 needle hits");
    assert!(!outcome.truncated);
}
