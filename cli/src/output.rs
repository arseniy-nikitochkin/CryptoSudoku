//! The two output streams, written by one thread so that a line is never cut by another.
//!
//! Commands, and the threads of `e2e`, send whole lines through [`Out`]. The thread that called
//! `run` writes them in the order they were sent.

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Arc;

pub(crate) enum Message {
    Output(String),
    Errors(String),
    /// Answers when everything sent before it has been written.
    Sync(Sender<()>),
    Stop,
}

/// Sends lines to the standard output (results) or the standard error (progress and errors).
#[derive(Clone)]
pub struct Out {
    sender: Sender<Message>,
    /// Set once the command has signed a transaction: the SDK's, reported by its progress, or
    /// the CLI's own.
    signed: Arc<AtomicBool>,
}

/// The text with every control character replaced by a visible stand-in, so that a text from
/// outside, such as a node's error message, cannot move the cursor, change what is on the screen
/// or reach the clipboard: C0 characters by their control picture (U+2400 and after), DEL by
/// U+2421, and C1 characters by U+FFFD. The same stand-in replaces the characters that set the
/// direction of text and the Unicode line and paragraph separators. A tab stays; the line end
/// stays when `keep_line_ends` is set and is a space otherwise.
fn clean(text: &str, keep_line_ends: bool) -> String {
    text.chars()
        .map(|c| match c {
            '\t' => c,
            '\n' if keep_line_ends => c,
            '\r' | '\n' => ' ',
            '\u{0}'..='\u{1f}' => char::from_u32(0x2400 + u32::from(c)).unwrap_or('\u{fffd}'),
            '\u{7f}' => '\u{2421}',
            '\u{80}'..='\u{9f}'
            | '\u{61c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}' => '\u{fffd}',
            _ => c,
        })
        .collect()
}

/// The text of a line: one line, whatever was put in.
fn single_line(text: &str) -> String {
    clean(text, false)
}

impl Out {
    pub(crate) fn new(sender: Sender<Message>, signed: Arc<AtomicBool>) -> Self {
        Self { sender, signed }
    }

    /// Records that a transaction was signed: from now on a failure to write the results is an
    /// unknown outcome.
    pub fn note_signed(&self) {
        self.signed.store(true, Ordering::SeqCst);
    }

    /// A result line, `name: value`.
    pub fn field(&self, name: &str, value: impl AsRef<str>) {
        let line = format!("{name}: {}\n", single_line(value.as_ref()));
        // A receiver that has gone leaves nobody to write to.
        let _ = self.sender.send(Message::Output(line));
    }

    /// A result line that is not a field, as `list` writes its lines.
    pub fn line(&self, text: impl AsRef<str>) {
        let _ = self
            .sender
            .send(Message::Output(format!("{}\n", single_line(text.as_ref()))));
    }

    /// Text for the standard output as it is: help and the version.
    pub fn text(&self, text: &str) {
        let mut text = clean(text, true);
        if !text.ends_with('\n') {
            text.push('\n');
        }
        let _ = self.sender.send(Message::Output(text));
    }

    /// A line of progress or of an error, in one piece.
    pub fn say(&self, text: impl AsRef<str>) {
        // Whatever the SDK, the host or a node put in a message, an address is shown as its host.
        let text = crate::cluster::reduce_urls(text.as_ref());
        let _ = self
            .sender
            .send(Message::Errors(format!("{}\n", single_line(&text))));
    }

    /// Lines of an error message: each of them is a line on its own.
    pub fn say_lines(&self, text: &str) {
        for line in text.lines() {
            self.say(line);
        }
    }

    /// Waits until everything sent so far has been written. What must be seen before a
    /// transaction is signed is written before it is signed.
    pub fn sync(&self) {
        let (answer, wait) = std::sync::mpsc::channel();
        if self.sender.send(Message::Sync(answer)).is_ok() {
            // A writer that has gone answers nobody; the wait ends then too.
            let _ = wait.recv();
        }
    }

    pub(crate) fn stop(&self) {
        let _ = self.sender.send(Message::Stop);
    }
}

/// Writes what is sent until `Stop`, or until every sender has gone. Returns the first failure to
/// write to the standard output, unless the pipe was closed: nobody is reading then.
pub(crate) fn pump(
    receiver: &Receiver<Message>,
    output: &mut (dyn Write + Send),
    errors: &mut (dyn Write + Send),
) -> Option<String> {
    let mut failure = None;
    while let Ok(message) = receiver.recv() {
        match message {
            Message::Output(text) => {
                let written = output
                    .write_all(text.as_bytes())
                    .and_then(|()| output.flush());
                if let Err(error) = written {
                    if error.kind() != std::io::ErrorKind::BrokenPipe && failure.is_none() {
                        failure = Some(error.to_string());
                    }
                }
            }
            Message::Errors(text) => {
                // A stream that cannot be written to has nobody reading it.
                let _ = errors.write_all(text.as_bytes());
                let _ = errors.flush();
            }
            Message::Sync(answer) => {
                let _ = answer.send(());
            }
            Message::Stop => break,
        }
    }
    failure
}
