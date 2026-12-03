use app_lib::commands::copy_file_inner as copy_file;
use std::fs;

#[test]
fn copy_creates_parent_dirs() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src.png").to_string_lossy().into_owned();
    let dst = dir.path().join("_assets/nested/image.png").to_string_lossy().into_owned();
    let bytes: Vec<u8> = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]; // PNG header
    fs::write(&src, &bytes).unwrap();

    copy_file(src, dst.clone()).unwrap();

    let copied = fs::read(&dst).unwrap();
    assert_eq!(copied, vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
}

#[test]
fn copy_overwrites_existing() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src.png").to_string_lossy().into_owned();
    let dst = dir.path().join("dst.png").to_string_lossy().into_owned();
    fs::write(&src, b"new").unwrap();
    fs::write(&dst, b"old").unwrap();

    copy_file(src, dst.clone()).unwrap();

    assert_eq!(fs::read(&dst).unwrap(), b"new");
}

#[test]
fn copy_missing_source_errors() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("missing.png").to_string_lossy().into_owned();
    let dst = dir.path().join("dst.png").to_string_lossy().into_owned();
    fs::write(&dst, b"original").unwrap();
    let result = copy_file(src, dst.clone());
    assert!(result.is_err());
    assert_eq!(fs::read(dst).unwrap(), b"original");
}

#[test]
fn copying_an_attachment_onto_itself_keeps_its_content() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("image.png").to_string_lossy().into_owned();
    fs::write(&path, b"image bytes").unwrap();
    copy_file(path.clone(), path.clone()).unwrap();
    assert_eq!(fs::read(path).unwrap(), b"image bytes");
}

#[test]
fn write_binary_creates_parent_dirs() {
    use app_lib::commands::write_binary_file_inner as write_binary_file;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sub/dir/file.bin").to_string_lossy().into_owned();
    write_binary_file(path.clone(), vec![1, 2, 3, 4]).unwrap();
    assert_eq!(fs::read(&path).unwrap(), vec![1, 2, 3, 4]);
}
