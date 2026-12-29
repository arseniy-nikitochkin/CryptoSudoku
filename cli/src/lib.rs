//! The command line of Sudoku Bounty (`docs/spec.md` 7.4), as a library: the binary passes in the
//! real network and clock, a test its own.

mod args;
mod cluster;
mod commands;
mod e2e;
mod fail;
mod keys;
mod lag;
mod output;
mod sender;
mod token;
mod values;

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread;

use sudoku_bounty_sdk::{Scheduler, Transport};

/// What a command reaches outside its arguments and its streams.
pub trait Host: Sync {
    /// The network behind an RPC endpoint.
    fn transport(&self, endpoint: &str) -> Arc<dyn Transport>;
    /// All waiting.
    fn scheduler(&self) -> Arc<dyn Scheduler>;
    /// The endpoint's genesis hash in base58, or why it could not be read. The reason never holds
    /// more of the endpoint than its host.
    fn genesis_hash(&self, endpoint: &str) -> Result<String, String>;
    /// The home directory.
    fn home_dir(&self) -> Option<PathBuf>;
    /// The value of `SUDOKU_BOUNTY_RPC_URL`.
    fn rpc_url(&self) -> Option<String>;
}

/// The standard streams.
pub struct Streams<'a> {
    /// Where `-` reads a solution from.
    pub input: &'a mut (dyn Read + Send),
    /// Results.
    pub output: &'a mut (dyn Write + Send),
    /// Progress and errors.
    pub errors: &'a mut (dyn Write + Send),
}

/// The host of an endpoint, the only part of it that may be shown.
pub fn endpoint_host(endpoint: &str) -> String {
    cluster::host_of(endpoint).unwrap_or_else(|| "the endpoint".to_owned())
}

/// Runs one command line, the program's name first, and returns the exit code: 0 for success, 1
/// for a failure after which nothing that was signed can still land, 2 for wrong usage, 3 for an
/// unknown outcome.
pub fn run(args: impl IntoIterator<Item = OsString>, host: &dyn Host, streams: Streams<'_>) -> u8 {
    let Streams {
        input,
        output,
        errors,
    } = streams;
    let args: Vec<OsString> = args.into_iter().collect();
    // The command runs on a thread of its own and this one writes what it says, so that a line
    // sent by one thread is never cut by another.
    thread::scope(|scope| {
        let (sender, receiver) = mpsc::channel();
        let signed = Arc::new(AtomicBool::new(false));
        let out = output::Out::new(sender, Arc::clone(&signed));
        let body = thread::Builder::new()
            .name("sudoku-bounty".into())
            .spawn_scoped(scope, move || {
                let code = commands::execute(&args, host, input, &out);
                out.stop();
                code
            });
        match body {
            Ok(handle) => {
                let failure = output::pump(&receiver, output, errors);
                match handle.join() {
                    Ok(code) => match failure {
                        Some(reason) if code == 0 => {
                            // A script that repeats a create after code 1 must not fund a
                            // second bounty: with something signed, the outcome is unknown.
                            if signed.load(Ordering::SeqCst) {
                                let _ = writeln!(
                                    errors,
                                    "error: cannot write to the standard output: {reason}. The \
                                     results may be incomplete; the signatures are above, on \
                                     standard error, and each can be looked up before anything \
                                     is sent again"
                                );
                                3
                            } else {
                                let _ = writeln!(
                                    errors,
                                    "error: cannot write to the standard output: {reason}"
                                );
                                1
                            }
                        }
                        _ => code,
                    },
                    Err(_) => {
                        // The panic hook of the binary has said what there is to say. A
                        // transaction may have been signed before it.
                        let _ = writeln!(
                            errors,
                            "error: the command ended unexpectedly; the outcome of a transaction it \
                             sent is unknown"
                        );
                        3
                    }
                }
            }
            Err(_) => {
                let _ = writeln!(errors, "error: cannot start a thread for the command");
                1
            }
        }
    })
}
