//! Solution storage.
//!
//! Between commit and reveal the solver must still have the solution. An entry is identified by
//! the bounty, the solver, the bounty's `created_slot` at the commit and the commitment.

use std::collections::HashMap;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;

use serde_json::Value;
use solana_address::Address;
use solana_signature::Signature;

use crate::abort::lock;
use crate::error::{SignedAttempt, StoreError, StoreOperation};

/// What identifies a stored solution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SolutionId {
    /// The bounty.
    pub bounty: Address,
    /// The solver.
    pub solver: Address,
    /// The bounty's `created_slot` at the commit.
    pub created_slot: u64,
    /// The commitment.
    pub commitment: [u8; 32],
}

/// A stored solution.
#[derive(Clone, PartialEq, Eq)]
pub struct StoredSolution {
    /// What identifies it.
    pub id: SolutionId,
    /// The solution.
    pub solution: Vec<u8>,
    /// Commits sent for it whose outcome is not known yet.
    pub pending: Vec<SignedAttempt>,
    /// The latest slot in which a commit for this bounty and solver is known to have landed.
    pub landed_slot: Option<u64>,
}

/// Leaves the solution out.
impl fmt::Debug for StoredSolution {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StoredSolution")
            .field("id", &self.id)
            .field("pending", &self.pending)
            .field("landed_slot", &self.landed_slot)
            .finish_non_exhaustive()
    }
}

/// Where a store keeps its entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StoreKind {
    /// In the process's memory. Lost when it ends.
    Memory,
    /// In files.
    File,
    /// Elsewhere: a store the caller wrote.
    Custom,
}

/// Which entries `list` returns. The default is all of them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SolutionFilter {
    /// Of this bounty.
    pub bounty: Option<Address>,
    /// Of this solver.
    pub solver: Option<Address>,
}

/// Where solutions are kept. A store that refuses to write stops a commit, unless the caller
/// allowed memory only.
pub trait SolutionStore: Send + Sync {
    /// Where it keeps its entries.
    fn kind(&self) -> StoreKind;

    /// Writes `entry`, unless one with the same id exists, which stays as it is. Returns whether
    /// this call wrote it.
    fn put(&self, entry: &StoredSolution) -> Result<bool, StoreError>;

    /// The entry with this id.
    fn get(&self, id: &SolutionId) -> Result<Option<StoredSolution>, StoreError>;

    /// The entries that match.
    fn list(&self, filter: &SolutionFilter) -> Result<Vec<StoredSolution>, StoreError>;

    /// Records a commit on an entry before it is sent. Fails when the entry does not exist.
    fn add_pending(&self, id: &SolutionId, attempt: &SignedAttempt) -> Result<(), StoreError>;

    /// Removes these commits from an entry, and records `landed_slot` when it is later than the
    /// one held. An entry that does not exist is not an error.
    fn clear_pending(
        &self,
        id: &SolutionId,
        signatures: &[Signature],
        landed_slot: Option<u64>,
    ) -> Result<(), StoreError>;

    /// Deletes an entry. One that does not exist is not an error.
    fn delete(&self, id: &SolutionId) -> Result<(), StoreError>;
}

/// A store in the process's memory. Its entries are lost when the process ends.
#[derive(Debug, Default)]
pub struct MemorySolutionStore {
    entries: Mutex<HashMap<SolutionId, StoredSolution>>,
}

impl MemorySolutionStore {
    /// An empty store.
    pub fn new() -> Self {
        Self::default()
    }
}

/// A store of one JSON file per entry in a directory, which is created when needed. The files
/// are those of the TypeScript SDK's file store, so either SDK can read what the other wrote.
///
/// They contain the solutions in the clear: protect the directory. The directories the store
/// creates have mode 0700, and one store must hold the solutions of one cluster only. A write
/// reaches the disk whole or not at all. An entry is never written over another one, and a file
/// that is not an entry is moved aside, never deleted. Saves and updates run one after another
/// within a process, across all stores, so one of several saves of an identity creates the entry
/// and the others find it. Without hard links the entry's file is visible to other processes while
/// it is written, so a file that is not an entry is read again for up to half a second before it is
/// moved aside. Of two processes that update the same entry at the same time, one update can be
/// lost. An operation that never ends (a network mount that hangs) holds up the other saves and
/// updates of the process.
#[derive(Debug)]
pub struct FileSolutionStore {
    directory: PathBuf,
}

impl FileSolutionStore {
    /// A store in `directory`.
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self {
            directory: directory.into(),
        }
    }
}

fn matches(entry: &StoredSolution, filter: &SolutionFilter) -> bool {
    filter.bounty.is_none_or(|b| b == entry.id.bounty)
        && filter.solver.is_none_or(|s| s == entry.id.solver)
}

/// The entry after `clear_pending`: the signatures removed, and `landed_slot` recorded when it is
/// later than the one held.
fn settled(
    mut entry: StoredSolution,
    signatures: &[Signature],
    landed_slot: Option<u64>,
) -> StoredSolution {
    entry.pending.retain(|p| !signatures.contains(&p.signature));
    entry.landed_slot = entry.landed_slot.max(landed_slot);
    entry
}

fn no_entry() -> StoreError {
    StoreError {
        operation: StoreOperation::Pending,
        message: "No stored solution to record a commit on.".into(),
    }
}

impl SolutionStore for MemorySolutionStore {
    fn kind(&self) -> StoreKind {
        StoreKind::Memory
    }

    fn put(&self, entry: &StoredSolution) -> Result<bool, StoreError> {
        let mut entries = lock(&self.entries);
        if entries.contains_key(&entry.id) {
            return Ok(false);
        }
        entries.insert(entry.id, entry.clone());
        Ok(true)
    }

    fn get(&self, id: &SolutionId) -> Result<Option<StoredSolution>, StoreError> {
        Ok(lock(&self.entries).get(id).cloned())
    }

    fn list(&self, filter: &SolutionFilter) -> Result<Vec<StoredSolution>, StoreError> {
        let entries = lock(&self.entries);
        Ok(entries
            .values()
            .filter(|e| matches(e, filter))
            .cloned()
            .collect())
    }

    fn add_pending(&self, id: &SolutionId, attempt: &SignedAttempt) -> Result<(), StoreError> {
        let mut entries = lock(&self.entries);
        entries
            .get_mut(id)
            .ok_or_else(no_entry)?
            .pending
            .push(*attempt);
        Ok(())
    }

    fn clear_pending(
        &self,
        id: &SolutionId,
        signatures: &[Signature],
        landed_slot: Option<u64>,
    ) -> Result<(), StoreError> {
        if let Some(entry) = lock(&self.entries).get_mut(id) {
            *entry = settled(entry.clone(), signatures, landed_slot);
        }
        Ok(())
    }

    fn delete(&self, id: &SolutionId) -> Result<(), StoreError> {
        lock(&self.entries).remove(id);
        Ok(())
    }
}

// ---------------------------------------------------------------- file format

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

/// The name of an entry's file, as the TypeScript SDK names it.
fn key(id: &SolutionId) -> String {
    format!(
        "{}.{}.{}.{}",
        id.bounty,
        id.solver,
        id.created_slot,
        hex(&id.commitment)
    )
}

/// The text of an entry, with the fields in the order of the TypeScript SDK's `serializeEntry`,
/// so that both write identical files. Written by hand: `serde_json` without its
/// `preserve_order` feature sorts the keys.
fn serialize(entry: &StoredSolution) -> String {
    let text = |value: String| Value::String(value).to_string();
    let pending: Vec<String> = entry
        .pending
        .iter()
        .map(|p| {
            format!(
                "{{\"signature\":{},\"lastValidBlockHeight\":{}}}",
                text(p.signature.to_string()),
                text(p.last_valid_block_height.to_string())
            )
        })
        .collect();
    let landed = entry.landed_slot.map_or_else(String::new, |slot| {
        format!(",\"landedSlot\":{}", text(slot.to_string()))
    });
    format!(
        "{{\"version\":1,\"bounty\":{},\"solver\":{},\"createdSlot\":{},\"commitment\":{},\"solution\":{},\"pending\":[{}]{}}}",
        text(entry.id.bounty.to_string()),
        text(entry.id.solver.to_string()),
        text(entry.id.created_slot.to_string()),
        text(hex(&entry.id.commitment)),
        text(hex(&entry.solution)),
        pending.join(","),
        landed
    )
}

/// A number written as a decimal string, or as a JSON integer.
fn number(value: &Value) -> Option<u64> {
    value
        .as_str()
        .and_then(|text| text.parse().ok())
        .or_else(|| value.as_u64())
}

/// Reads an entry; `None` when the text is not one. Fields it does not know are left out.
fn parse(text: &str) -> Option<StoredSolution> {
    let value: Value = serde_json::from_str(text).ok()?;
    if value.get("version")?.as_u64()? != 1 {
        return None;
    }
    let address = |name: &str| Address::from_str(value.get(name)?.as_str()?).ok();
    let pending = match value.get("pending") {
        Some(Value::Array(items)) => items
            .iter()
            .map(|p| {
                Some(SignedAttempt {
                    signature: Signature::from_str(p.get("signature")?.as_str()?).ok()?,
                    last_valid_block_height: number(p.get("lastValidBlockHeight")?)?,
                })
            })
            .collect::<Option<Vec<_>>>()?,
        _ => Vec::new(),
    };
    let landed_slot = match value.get("landedSlot") {
        None | Some(Value::Null) => None,
        Some(slot) => Some(number(slot)?),
    };
    Some(StoredSolution {
        id: SolutionId {
            bounty: address("bounty")?,
            solver: address("solver")?,
            created_slot: number(value.get("createdSlot")?)?,
            commitment: unhex(value.get("commitment")?.as_str()?)?.try_into().ok()?,
        },
        solution: unhex(value.get("solution")?.as_str()?)?,
        pending,
        landed_slot,
    })
}

// ------------------------------------------------------------------ file store

fn store_error(operation: StoreOperation, error: &io::Error) -> StoreError {
    StoreError {
        operation,
        message: error.to_string(),
    }
}

/// Creates `directory` and the parents that are missing, each readable and writable by its owner
/// only, whatever the umask is. A directory that is there already is not changed. Platforms
/// without modes get the plain `create_dir_all`.
fn create_private_dirs(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let mut missing: Vec<&Path> = directory
            .ancestors()
            .take_while(|path| !path.as_os_str().is_empty() && !path.exists())
            .collect();
        missing.reverse();
        for path in missing {
            match fs::DirBuilder::new().mode(0o700).create(path) {
                // The mode given above is cut by the umask; this one is not.
                Ok(()) => fs::set_permissions(path, fs::Permissions::from_mode(0o700))?,
                // Made by another process in the meantime: not ours to change.
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists && path.is_dir() => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(directory)
    }
}

/// A name nobody can guess, so that a link placed there by another user is not followed: 12
/// random bytes. A system without randomness is an error of the write, never a name without them.
fn unique(target: &Path, tag: &str) -> io::Result<PathBuf> {
    let mut random = [0u8; 12];
    getrandom::fill(&mut random)
        .map_err(|_| io::Error::other("the system has no source of randomness"))?;
    let mut name = target.as_os_str().to_owned();
    name.push(format!(".{tag}-{}-{}", std::process::id(), hex(&random)));
    Ok(PathBuf::from(name))
}

/// Writes `text` to a new file and forces it to disk, so that what is renamed or linked into place
/// is whole: a crash leaves the old file or the new one, never half of one. `exclusive` makes it
/// fail when the name is taken.
fn write_durably(path: &Path, text: &str, exclusive: bool) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true);
    if exclusive {
        options.create_new(true);
    } else {
        options.create(true).truncate(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file: File = options.open(path)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()
}

/// Forces the directory that holds `path` to disk, so that a new name in it survives a crash.
/// Other platforms have no way to do it.
fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        let directory = path.parent().filter(|p| !p.as_os_str().is_empty());
        match File::open(directory.unwrap_or_else(|| Path::new(".")))?.sync_all() {
            // Network and FUSE file systems cannot sync a directory. The file itself was written
            // and synced, so refusing the entry would lose a solution for nothing.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
                ) =>
            {
                Ok(())
            }
            other => other,
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

/// Held by every save and update of a file store, so that they run one after another in this
/// process, across all stores. Nothing that holds it takes it again.
static TURN: Mutex<()> = Mutex::new(());

impl FileSolutionStore {
    fn path(&self, id: &SolutionId) -> PathBuf {
        self.directory.join(format!("{}.json", key(id)))
    }

    /// The entry in a file; `None` when there is no file or it is not an entry.
    fn load(&self, id: &SolutionId) -> io::Result<Option<StoredSolution>> {
        match fs::read(self.path(id)) {
            Ok(bytes) => Ok(std::str::from_utf8(&bytes).ok().and_then(parse)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Puts an entry in place over its file, whole.
    fn replace(&self, entry: &StoredSolution) -> io::Result<()> {
        let target = self.path(&entry.id);
        // A name of its own: two writers of one entry never share a temporary file, and a
        // leftover one has no `.json` extension, so it is never read as an entry.
        let temporary = unique(&target, "tmp")?;
        self.replace_via(&target, &temporary, entry)
    }

    /// [`replace`](Self::replace) with the temporary file's name chosen by the caller.
    fn replace_via(
        &self,
        target: &Path,
        temporary: &Path,
        entry: &StoredSolution,
    ) -> io::Result<()> {
        let (target, temporary) = (target.to_path_buf(), temporary.to_path_buf());
        if let Err(error) = write_durably(&temporary, &serialize(entry), true) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
        if let Err(error) = fs::rename(&temporary, &target) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
        sync_directory(&target)
    }

    /// Links a whole new file to `target`; `false` when the name is taken.
    fn create(target: &Path, text: &str) -> io::Result<bool> {
        Self::create_via(target, text, &unique(target, "new")?)
    }

    /// [`create`](Self::create) with the temporary file's name chosen by the caller.
    fn create_via(target: &Path, text: &str, temporary: &Path) -> io::Result<bool> {
        let temporary = temporary.to_path_buf();
        if let Err(error) = write_durably(&temporary, text, true) {
            let _ = fs::remove_file(&temporary);
            return Err(error);
        }
        let linked = match fs::hard_link(&temporary, target) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            // A file system without hard links: create the entry's file exclusively instead. A
            // crash in the middle leaves a truncated file, which `put` sets aside like any file
            // that is not an entry.
            Err(_) => match write_durably(target, text, true) {
                Ok(()) => Ok(true),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
                Err(error) => Err(error),
            },
        };
        let _ = fs::remove_file(&temporary);
        // The new name must survive a crash before the call returns.
        if matches!(linked, Ok(true)) {
            sync_directory(target)?;
        }
        linked
    }

    fn put_entry(&self, entry: &StoredSolution) -> io::Result<bool> {
        // One save at a time in this process, for every store: a file that another save of this
        // process is still writing is then never taken for a damaged one.
        let _saving = lock(&TURN);
        create_private_dirs(&self.directory)?;
        let target = self.path(&entry.id);
        let text = serialize(entry);
        'attempts: for _ in 0..3 {
            if Self::create(&target, &text)? {
                return Ok(true);
            }
            // Another process may still be writing the file: read it again for up to half a
            // second before taking it for a damaged one.
            for round in 0..=10 {
                if round > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                match fs::read(&target) {
                    Ok(bytes) => {
                        if std::str::from_utf8(&bytes).ok().and_then(parse).is_some() {
                            return Ok(false);
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => continue 'attempts,
                    Err(error) => return Err(error),
                }
            }
            // The name is taken by a file that is not an entry: keep its bytes, make room.
            match fs::rename(&target, unique(&target, "unreadable")?) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::other("the entry's file could not be created"))
    }

    fn list_entries(&self, filter: &SolutionFilter) -> io::Result<Vec<StoredSolution>> {
        let names = match fs::read_dir(&self.directory) {
            Ok(names) => names,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut out = Vec::new();
        for name in names {
            let path = name?.path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            // A file that is not an entry (truncated) is skipped, and left where it is.
            if let Some(entry) = std::str::from_utf8(&bytes).ok().and_then(parse) {
                if matches(&entry, filter) {
                    out.push(entry);
                }
            }
        }
        Ok(out)
    }
}

impl SolutionStore for FileSolutionStore {
    fn kind(&self) -> StoreKind {
        StoreKind::File
    }

    fn put(&self, entry: &StoredSolution) -> Result<bool, StoreError> {
        self.put_entry(entry)
            .map_err(|e| store_error(StoreOperation::Write, &e))
    }

    fn get(&self, id: &SolutionId) -> Result<Option<StoredSolution>, StoreError> {
        self.load(id)
            .map_err(|e| store_error(StoreOperation::Read, &e))
    }

    fn list(&self, filter: &SolutionFilter) -> Result<Vec<StoredSolution>, StoreError> {
        self.list_entries(filter)
            .map_err(|e| store_error(StoreOperation::Read, &e))
    }

    fn add_pending(&self, id: &SolutionId, attempt: &SignedAttempt) -> Result<(), StoreError> {
        let _turn = lock(&TURN);
        let pending = |e: io::Error| store_error(StoreOperation::Pending, &e);
        let mut entry = self.load(id).map_err(pending)?.ok_or_else(no_entry)?;
        entry.pending.push(*attempt);
        self.replace(&entry).map_err(pending)
    }

    fn clear_pending(
        &self,
        id: &SolutionId,
        signatures: &[Signature],
        landed_slot: Option<u64>,
    ) -> Result<(), StoreError> {
        let _turn = lock(&TURN);
        let pending = |e: io::Error| store_error(StoreOperation::Pending, &e);
        match self.load(id).map_err(pending)? {
            None => Ok(()),
            Some(entry) => self
                .replace(&settled(entry, signatures, landed_slot))
                .map_err(pending),
        }
    }

    fn delete(&self, id: &SolutionId) -> Result<(), StoreError> {
        let _turn = lock(&TURN);
        match fs::remove_file(self.path(id)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                Err(store_error(StoreOperation::Delete, &error))
            }
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
#[path = "../tests/unit/stores.rs"]
mod tests;
