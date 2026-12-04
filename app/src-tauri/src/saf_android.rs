//! #148 (Magic OS follow-up) — Storage Access Framework (SAF) folder access.
//!
//! On some OEM ROMs (Honor/Huawei Magic OS) MANAGE_EXTERNAL_STORAGE grants
//! nothing: `isExternalStorageManager()` is true but `std::fs` on
//! `/storage/emulated/0` still hits EACCES even after a restart. SAF is the
//! universal, permission-free path — the user picks a folder in the system
//! dialog and we read/write it via ContentResolver.
//!
//! The heavy ContentResolver/cursor/stream work lives in Kotlin
//! (`MainActivity`, force-committed) as @JvmStatic string-in/string-out
//! methods; this module is a thin JNI bridge that calls them. Data methods
//! return a JSON envelope `{"ok":true,"v":…}` / `{"ok":false,"e":"msg"}` so we
//! never juggle Java exceptions across the boundary. Off-Android everything is
//! a stub (SAF is Android-only; desktop uses ordinary paths).

use serde::{Deserialize, Serialize};

/// One child entry from a SAF folder listing.
#[derive(Serialize, Deserialize, Clone)]
pub struct SafEntry {
    pub name: String,
    #[serde(rename = "docId")]
    pub doc_id: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
}

fn validate_non_empty(label: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("SAF {label} must not be empty"));
    }
    Ok(())
}

fn validate_doc_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains(['/', '\\', '\0'])
    {
        return Err(format!("invalid SAF document name: {name:?}"));
    }
    Ok(())
}

/// Parse the `{"ok":…}` JSON envelope returned by Kotlin `MainActivity` SAF methods.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn unwrap_envelope(json: &str) -> Result<serde_json::Value, String> {
    let v: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("invalid SAF response JSON: {e}"))?;
    if v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false) {
        Ok(v.get("v").cloned().unwrap_or(serde_json::Value::Null))
    } else {
        Err(v
            .get("e")
            .and_then(|e| e.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("SAF error")
            .to_string())
    }
}

/// Interpret the `deleteDoc` envelope: `DocumentsContract.deleteDocument` returns
/// a boolean (`{"ok":true,"v":false}` when deletion was refused), which must
/// surface as an error rather than silent success.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn parse_delete_envelope(json: &str) -> Result<(), String> {
    let v = unwrap_envelope(json)?;
    if v.as_bool() == Some(false) {
        return Err("SAF deleteDocument returned false".into());
    }
    Ok(())
}

/// Launch the system folder picker (ACTION_OPEN_DOCUMENT_TREE). Fire-and-forget;
/// the frontend polls `saf_poll_picked` for the result.
#[tauri::command]
pub fn saf_pick_folder() -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        imp::pick_folder()
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("SAF is Android-only".into())
    }
}

/// Poll for the picker result: `None` = still open / not launched, `Some("")`
/// = user cancelled, `Some(uri)` = a granted tree URI.
#[tauri::command]
pub fn saf_poll_picked() -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        imp::poll_picked()
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(None)
    }
}

/// Tree URIs we still hold a persisted (survives-restart) grant for.
#[tauri::command]
pub fn saf_persisted_trees() -> Result<Vec<String>, String> {
    #[cfg(target_os = "android")]
    {
        imp::persisted_trees()
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(vec![])
    }
}

/// Root documentId for a tree URI (the folder the user picked).
#[tauri::command]
pub fn saf_tree_root(tree_uri: String) -> Result<String, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    #[cfg(target_os = "android")]
    {
        imp::tree_root(&tree_uri)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = tree_uri;
        Err("SAF is Android-only".into())
    }
}

/// Human-readable name of a document (used for the workspace folder label).
#[tauri::command]
pub fn saf_tree_name(tree_uri: String, doc_id: String) -> Result<String, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    #[cfg(target_os = "android")]
    {
        imp::tree_name(&tree_uri, &doc_id)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id);
        Err("SAF is Android-only".into())
    }
}

/// List the children of (tree_uri, doc_id).
#[tauri::command]
pub fn saf_list(tree_uri: String, doc_id: String) -> Result<Vec<SafEntry>, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    #[cfg(target_os = "android")]
    {
        imp::list(&tree_uri, &doc_id)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id);
        Err("SAF is Android-only".into())
    }
}

/// Read a document as UTF-8 text.
#[tauri::command]
pub fn saf_read(tree_uri: String, doc_id: String) -> Result<String, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    #[cfg(target_os = "android")]
    {
        imp::read(&tree_uri, &doc_id)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id);
        Err("SAF is Android-only".into())
    }
}

/// Overwrite a document with UTF-8 text.
#[tauri::command]
pub fn saf_write(tree_uri: String, doc_id: String, content: String) -> Result<(), String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    #[cfg(target_os = "android")]
    {
        imp::write(&tree_uri, &doc_id, &content)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id, content);
        Err("SAF is Android-only".into())
    }
}

/// Create a new document under `parent_doc_id`; returns the new documentId.
#[tauri::command]
pub fn saf_create(
    tree_uri: String,
    parent_doc_id: String,
    mime: String,
    name: String,
) -> Result<String, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("parentDocId", &parent_doc_id)?;
    validate_non_empty("mime", &mime)?;
    validate_doc_name(&name)?;
    #[cfg(target_os = "android")]
    {
        imp::create(&tree_uri, &parent_doc_id, &mime, &name)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, parent_doc_id, mime, name);
        Err("SAF is Android-only".into())
    }
}

/// Delete a document (file or empty directory).
#[tauri::command]
pub fn saf_delete(tree_uri: String, doc_id: String) -> Result<(), String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    #[cfg(target_os = "android")]
    {
        imp::delete(&tree_uri, &doc_id)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id);
        Err("SAF is Android-only".into())
    }
}

/// Rename a document in place (SAF renameDocument — display-name change
/// within the SAME folder). Returns the NEW documentId: providers are free
/// to reissue ids on rename, so callers MUST repoint to the returned value.
#[tauri::command]
pub fn saf_rename(tree_uri: String, doc_id: String, new_name: String) -> Result<String, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    validate_doc_name(&new_name)?;
    #[cfg(target_os = "android")]
    {
        imp::rename(&tree_uri, &doc_id, &new_name)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id, new_name);
        Err("SAF is Android-only".into())
    }
}

/// Move a document to another folder of the SAME tree (SAF moveDocument,
/// API 24+). Returns the NEW documentId — same reissue caveat as
/// saf_rename. Cross-tree moves are refused by the provider.
#[tauri::command]
pub fn saf_move(
    tree_uri: String,
    doc_id: String,
    parent_doc_id: String,
    new_parent_doc_id: String,
) -> Result<String, String> {
    validate_non_empty("treeUri", &tree_uri)?;
    validate_non_empty("docId", &doc_id)?;
    validate_non_empty("parentDocId", &parent_doc_id)?;
    validate_non_empty("newParentDocId", &new_parent_doc_id)?;
    #[cfg(target_os = "android")]
    {
        imp::move_doc(&tree_uri, &doc_id, &parent_doc_id, &new_parent_doc_id)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (tree_uri, doc_id, parent_doc_id, new_parent_doc_id);
        Err("SAF is Android-only".into())
    }
}

#[cfg(target_os = "android")]
mod imp {
    use super::{parse_delete_envelope, unwrap_envelope, SafEntry};
    use jni::objects::{JObject, JString, JValue};
    use jni::JavaVM;

    const CLS: &str = "app/catstepmd/MainActivity";

    fn with_env<T>(f: impl FnOnce(&mut jni::JNIEnv) -> Result<T, String>) -> Result<T, String> {
        let ctx = ndk_context::android_context();
        if ctx.vm().is_null() {
            return Err("android JavaVM not initialized".into());
        }
        let vm = unsafe { JavaVM::from_raw(ctx.vm().cast()) }.map_err(|e| e.to_string())?;
        let mut env = vm.attach_current_thread().map_err(|e| e.to_string())?;
        let res = f(&mut env);
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
            if res.is_ok() {
                return Err("java exception in saf_android".into());
            }
        }
        res
    }

    fn check_exc(env: &mut jni::JNIEnv, what: &str) -> Result<(), String> {
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_clear();
            return Err(format!("java exception in {what}"));
        }
        Ok(())
    }

    /// Call a static method returning a (nullable) java.lang.String using an
    /// already-attached JNIEnv.
    fn call_str_opt_in(
        env: &mut jni::JNIEnv,
        method: &str,
        sig: &str,
        args: &[JValue],
    ) -> Result<Option<String>, String> {
        let res = env.call_static_method(CLS, method, sig, args);
        check_exc(env, method)?;
        let obj = res.map_err(|e| e.to_string())?.l().map_err(|e| e.to_string())?;
        if obj.is_null() {
            return Ok(None);
        }
        let s: String = env
            .get_string(&JString::from(obj))
            .map_err(|e| e.to_string())?
            .into();
        Ok(Some(s))
    }

    /// Call a static method whose java.lang.String result must be non-null.
    fn call_str_in(
        env: &mut jni::JNIEnv,
        method: &str,
        sig: &str,
        args: &[JValue],
    ) -> Result<String, String> {
        call_str_opt_in(env, method, sig, args)?.ok_or_else(|| format!("{method} returned null"))
    }

    fn jstr<'a>(env: &mut jni::JNIEnv<'a>, s: &str) -> Result<JObject<'a>, String> {
        env.new_string(s).map(Into::into).map_err(|e| e.to_string())
    }

    pub fn pick_folder() -> Result<(), String> {
        with_env(|env| {
            let res = env.call_static_method(CLS, "launchFolderPicker", "()V", &[]);
            check_exc(env, "launchFolderPicker")?;
            res.map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn poll_picked() -> Result<Option<String>, String> {
        with_env(|env| call_str_opt_in(env, "pollPicked", "()Ljava/lang/String;", &[]))
    }

    pub fn persisted_trees() -> Result<Vec<String>, String> {
        let json = with_env(|env| {
            call_str_in(env, "persistedTrees", "()Ljava/lang/String;", &[])
        })?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    }

    pub fn tree_root(tree: &str) -> Result<String, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let json = call_str_in(
                env,
                "treeRootDocId",
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a)],
            )?;
            unwrap_envelope(&json)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "treeRootDocId: not a string".into())
        })
    }

    pub fn tree_name(tree: &str, doc: &str) -> Result<String, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let json = call_str_in(
                env,
                "treeDisplayName",
                "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a), JValue::Object(&b)],
            )?;
            unwrap_envelope(&json)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "treeDisplayName: not a string".into())
        })
    }

    pub fn list(tree: &str, doc: &str) -> Result<Vec<SafEntry>, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let json = call_str_in(
                env,
                "list",
                "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a), JValue::Object(&b)],
            )?;
            let arr = unwrap_envelope(&json)?;
            serde_json::from_value(arr).map_err(|e| e.to_string())
        })
    }

    pub fn read(tree: &str, doc: &str) -> Result<String, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let json = call_str_in(
                env,
                "readText",
                "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a), JValue::Object(&b)],
            )?;
            unwrap_envelope(&json)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "readText: not a string".into())
        })
    }

    pub fn write(tree: &str, doc: &str, content: &str) -> Result<(), String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let c = jstr(env, content)?;
            let json = call_str_in(
                env,
                "writeText",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a), JValue::Object(&b), JValue::Object(&c)],
            )?;
            unwrap_envelope(&json).map(|_| ())
        })
    }

    pub fn create(tree: &str, parent: &str, mime: &str, name: &str) -> Result<String, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, parent)?;
            let c = jstr(env, mime)?;
            let d = jstr(env, name)?;
            let json = call_str_in(
                env,
                "createDoc",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[
                    JValue::Object(&a),
                    JValue::Object(&b),
                    JValue::Object(&c),
                    JValue::Object(&d),
                ],
            )?;
            unwrap_envelope(&json)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "createDoc: not a string".into())
        })
    }

    pub fn delete(tree: &str, doc: &str) -> Result<(), String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let json = call_str_in(
                env,
                "deleteDoc",
                "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a), JValue::Object(&b)],
            )?;
            parse_delete_envelope(&json)
        })
    }

    pub fn rename(tree: &str, doc: &str, new_name: &str) -> Result<String, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let c = jstr(env, new_name)?;
            let json = call_str_in(
                env,
                "renameDoc",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[JValue::Object(&a), JValue::Object(&b), JValue::Object(&c)],
            )?;
            unwrap_envelope(&json)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "renameDoc: not a string".into())
        })
    }

    pub fn move_doc(
        tree: &str,
        doc: &str,
        parent: &str,
        new_parent: &str,
    ) -> Result<String, String> {
        with_env(|env| {
            let a = jstr(env, tree)?;
            let b = jstr(env, doc)?;
            let c = jstr(env, parent)?;
            let d = jstr(env, new_parent)?;
            let json = call_str_in(
                env,
                "moveDoc",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[
                    JValue::Object(&a),
                    JValue::Object(&b),
                    JValue::Object(&c),
                    JValue::Object(&d),
                ],
            )?;
            unwrap_envelope(&json)?
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "moveDoc: not a string".into())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saf_envelope_unwraps_ok_and_surfaces_errors() {
        assert_eq!(
            unwrap_envelope(r#"{"ok":true,"v":"primary:Notes"}"#).unwrap(),
            serde_json::json!("primary:Notes")
        );
        assert_eq!(
            unwrap_envelope(r#"{"ok":false,"e":"permission denied"}"#).unwrap_err(),
            "permission denied"
        );
        assert_eq!(
            unwrap_envelope(r#"{"ok":false,"e":""}"#).unwrap_err(),
            "SAF error"
        );
        assert!(unwrap_envelope("not json").is_err());
    }

    #[test]
    fn saf_delete_envelope_refuses_false_result() {
        assert!(parse_delete_envelope(r#"{"ok":true,"v":true}"#).is_ok());
        assert!(parse_delete_envelope(r#"{"ok":true,"v":false}"#)
            .unwrap_err()
            .contains("false"));
        assert!(parse_delete_envelope(r#"{"ok":false,"e":"locked"}"#)
            .unwrap_err()
            .contains("locked"));
    }

    #[test]
    fn saf_input_validation_rejects_empty_and_traversal_names() {
        assert!(saf_tree_root("   ".into()).is_err());
        assert!(saf_list("content://tree".into(), "".into()).is_err());
        assert!(saf_create(
            "content://tree".into(),
            "doc".into(),
            "text/markdown".into(),
            "../evil.md".into()
        )
        .is_err());
        assert!(saf_rename("content://tree".into(), "doc".into(), ".".into()).is_err());
        assert!(saf_rename("content://tree".into(), "doc".into(), "a/b.md".into()).is_err());
    }
}
