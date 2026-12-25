#![cfg(desktop)]

use std::{env, fs, path::PathBuf};
use verafolio_lib::study_python::{find_interpreter, probe, trace};

#[test]
fn detection_prefers_python3_without_starting_an_unapproved_interpreter() {
    let root = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let paths = [root.join("first"), root.join("second")];
    for folder in &paths {
        fs::create_dir_all(folder).unwrap();
    }
    let generic = paths[0].join(format!("python{}", env::consts::EXE_SUFFIX));
    let python3 = paths[1].join(format!("python3{}", env::consts::EXE_SUFFIX));
    fs::write(&generic, []).unwrap();
    assert_eq!(find_interpreter(&paths), Some(generic));
    fs::write(&python3, []).unwrap();
    assert_eq!(find_interpreter(&paths), Some(python3));
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "Set VERAFOLIO_TEST_PYTHON to a trusted CPython 3.10+ interpreter"]
fn selected_interpreter_replays_print_and_rejects_a_changed_interpreter() {
    let path = PathBuf::from(env::var_os("VERAFOLIO_TEST_PYTHON").unwrap());
    let (version, fingerprint) = probe(&path).unwrap();
    assert!(version.starts_with("3."));
    let source = "a = 1\nb = 2\nprint(a + b)";
    let reply = trace(&path, &fingerprint, source, &[]).unwrap();
    assert_eq!(reply["frames"][2]["stdout"], "3\n");
    assert_eq!(reply["frames"][2]["stack_vars"]["b"], "2");
    assert_eq!(trace(&path, "changed", source, &[]).unwrap_err(), "changed");
    assert_eq!(
        trace(&path, &fingerprint, source, &[0; 65]).unwrap_err(),
        "limit"
    );
}
