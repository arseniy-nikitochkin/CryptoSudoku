//! Key files: reading one without ever showing it, and writing new ones private.

use std::fs::{DirBuilder, OpenOptions};
use std::io::Read;
use std::path::Path;

use solana_keypair::Keypair;

/// The largest key file read: a key file is 64 numbers, a few hundred bytes.
const LIMIT: u64 = 4_096;

/// The path as shown in errors; a value made only of digits, dots and underscores, as long as a
/// board, is named as the value given instead.
fn shown_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    let boardlike = text.chars().count() >= 9
        && text
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == '_' || c.is_whitespace());
    if boardlike {
        "given with --keypair".to_string()
    } else {
        path.display().to_string()
    }
}

/// Reads a key file in the form `solana-keygen` writes: a JSON array of 64 numbers. The error
/// names the path and never the contents.
pub fn read_key(path: &Path) -> Result<Keypair, String> {
    // A board given in place of a file name is not repeated: it could be a solution.
    let shown = shown_path(path);
    let file = std::fs::File::open(path)
        .map_err(|error| format!("cannot read the key file {shown}: {}", kind(&error)))?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("cannot read the key file {shown}: {}", kind(&error)))?;
    if u64::try_from(bytes.len()).map_or(true, |n| n > LIMIT) {
        return Err(format!("{shown} is not a key file: it is too large"));
    }
    solana_keypair::read_keypair(&mut bytes.as_slice()).map_err(|_| {
        format!("{shown} is not a key file: it must be a JSON array of 64 numbers, as `solana-keygen new` writes")
    })
}

/// The reason of an I/O error, as its kind: `permission denied`, `entity not found`.
fn kind(error: &std::io::Error) -> String {
    error.kind().to_string()
}

/// Writes a new key file that nobody else can read from the moment it exists, and never over a
/// file that is there.
pub fn write_new_key(path: &Path, key: &Keypair) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|error| {
        format!(
            "cannot create the key file {}: {}",
            path.display(),
            kind(&error)
        )
    })?;
    solana_keypair::write_keypair(key, &mut file)
        .map_err(|_| format!("cannot write the key file {}", path.display()))?;
    // On disk before anything is sent to the key: a crash must not lose a funded key.
    file.sync_all().map_err(|error| {
        format!(
            "cannot write the key file {}: {}",
            path.display(),
            kind(&error)
        )
    })
}

/// Makes the directory entries of `dir` durable, so that the files made in it survive a crash.
pub fn sync_dir(dir: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        let handle = std::fs::File::open(dir)
            .map_err(|error| format!("cannot open {}: {}", dir.display(), kind(&error)))?;
        handle
            .sync_all()
            .map_err(|error| format!("cannot sync {}: {}", dir.display(), kind(&error)))?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

/// Creates a directory, and the parents it needs, readable by its owner only. A directory that
/// is there already is left as it is.
pub fn create_private_dirs(path: &Path) -> Result<(), String> {
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|error| {
        format!(
            "cannot create the directory {}: {}",
            path.display(),
            kind(&error)
        )
    })
}

/// Creates a new directory, readable by its owner only; the parent must exist. `Ok(false)` when
/// the name is taken.
pub fn create_private_dir(path: &Path) -> Result<bool, String> {
    let mut builder = DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
        Err(error) => {
            return Err(format!(
                "cannot create the directory {}: {}",
                path.display(),
                kind(&error)
            ))
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The mode above is cut by the umask; this one is not.
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).map_err(
            |error| {
                format!(
                    "cannot set the mode of {}: {}",
                    path.display(),
                    kind(&error)
                )
            },
        )?;
    }
    Ok(true)
}
