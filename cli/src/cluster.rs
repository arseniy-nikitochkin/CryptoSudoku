//! The endpoint: what `--url` names, which computer it is, and which cluster answers there.

use std::net::IpAddr;

/// The genesis hash of mainnet-beta, which no subcommand signs for (spec 7.4, 14.2).
pub const MAINNET_GENESIS: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/// The genesis hash of devnet.
pub const DEVNET_GENESIS: &str = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

const DEVNET_URL: &str = "https://api.devnet.solana.com";
const LOCAL_URL: &str = "http://127.0.0.1:8899";

/// An RPC endpoint. Only [`shown`](Self::shown) may be printed: the rest of the address can hold
/// an access key.
#[derive(Clone)]
pub struct Endpoint {
    /// The address to connect to.
    pub url: String,
    /// What may be shown of it: its host.
    pub shown: String,
    /// How `--url` is written in a command that repeats this one: `devnet` or `localhost`, or
    /// nothing when it was another address, which is not to be printed.
    pub preset: Option<&'static str>,
    /// Where the address came from.
    pub source: Source,
}

/// Where an endpoint was named.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// Nowhere: the default.
    Default,
    /// `--url`.
    Argument,
    /// `SUDOKU_BOUNTY_RPC_URL`.
    Environment,
}

impl Endpoint {
    /// What an error text must not hold: the address, and the parts of it that can carry a key.
    fn secrets(&self) -> Vec<String> {
        let mut secrets = vec![self.url.clone()];
        if let Some((_, rest)) = self.url.split_once("://") {
            let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
            let (authority, tail) = rest.split_at(authority_end);
            if let Some((userinfo, _)) = authority.rsplit_once('@') {
                secrets.push(userinfo.to_owned());
            }
            let tail = tail.trim_matches(['/', '?', '#']);
            if tail.len() >= 4 {
                secrets.push(tail.to_owned());
            }
        }
        secrets
    }

    /// The `--url` option of a `sudoku-bounty` command that repeats this one, with a space in
    /// front, or nothing when the environment still names the endpoint. The address of an
    /// endpoint is never printed, only where it came from.
    pub fn option(&self) -> String {
        match (self.preset, self.source) {
            (Some(preset), _) => format!(" --url {preset}"),
            (None, Source::Environment) => String::new(),
            (None, _) => " --url <the endpoint you gave with --url>".to_owned(),
        }
    }

    /// The `--url` option of a Solana CLI command, which does not read this tool's environment
    /// variable: it is named, so that the Solana CLI's configuration is not used.
    pub fn solana_option(&self) -> String {
        match (self.preset, self.source) {
            (Some(preset), _) => format!(" --url {preset}"),
            (None, Source::Environment) => " --url \"$SUDOKU_BOUNTY_RPC_URL\"".to_owned(),
            (None, _) => " --url <the endpoint you gave with --url>".to_owned(),
        }
    }

    /// `text` with the endpoint's address, and the parts of it that can hold a key, replaced by
    /// its host.
    pub fn scrub(&self, text: &str) -> String {
        scrub_secrets(text, &self.secrets(), &self.shown)
    }

    /// [`scrub`](Self::scrub) for text from a node or an SDK error, on one line: a line break in
    /// it must not start a line of its own, where it could pass for a line of the CLI's.
    pub fn scrub_line(&self, text: &str) -> String {
        self.scrub(text).replace(['\r', '\n'], " ")
    }
}

/// Replaces each of `secrets`, longest first, with `shown`.
pub fn scrub_secrets(text: &str, secrets: &[String], shown: &str) -> String {
    let mut secrets: Vec<&String> = secrets.iter().filter(|s| !s.is_empty()).collect();
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    let mut text = text.to_owned();
    for secret in secrets {
        text = text.replace(secret.as_str(), shown);
    }
    text
}

/// The endpoint `--url`, or the environment, or the default names.
pub fn resolve(argument: Option<&str>, environment: Option<String>) -> Result<Endpoint, String> {
    let from_environment = environment.filter(|v| !v.is_empty());
    let (given, source) = match (argument, from_environment.as_deref()) {
        (Some(text), _) => (Some(text), Source::Argument),
        (None, Some(text)) => (Some(text), Source::Environment),
        (None, None) => (None, Source::Default),
    };
    match given.map(str::trim) {
        None | Some("devnet") => Ok(Endpoint {
            url: DEVNET_URL.into(),
            shown: "api.devnet.solana.com".into(),
            preset: Some("devnet"),
            source,
        }),
        Some("localhost") => Ok(Endpoint {
            url: LOCAL_URL.into(),
            shown: "127.0.0.1".into(),
            preset: Some("localhost"),
            source,
        }),
        Some(url) => match host_of(url) {
            Some(host) => Ok(Endpoint {
                url: url.to_owned(),
                shown: host,
                preset: None,
                source,
            }),
            None => Err(
                "the endpoint is not an http or https address with a host; it is not \
                         shown because it can hold an access key"
                    .into(),
            ),
        },
    }
}

/// The host of an http or https address, in lowercase and without brackets: the part after any
/// credentials and before the port. `None` when the address is not one a client would read the
/// same way: anything with a backslash, a space or a control character is refused.
pub fn host_of(url: &str) -> Option<String> {
    if url
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return None;
    }
    let (scheme, rest) = url.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    // Credentials end at the last `@`.
    let host_and_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let (host, port) = if let Some(bracketed) = host_and_port.strip_prefix('[') {
        let (host, after) = bracketed.split_once(']')?;
        let port = if after.is_empty() {
            ""
        } else {
            after.strip_prefix(':')?
        };
        (host, port)
    } else {
        match host_and_port.split_once(':') {
            Some((host, port)) => (host, port),
            None => (host_and_port, ""),
        }
    };
    if host.is_empty() || host.contains(['@', '[', ']']) {
        return None;
    }
    if !port.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

/// Whether the endpoint is this computer: the host `localhost`, or a loopback address.
pub fn is_this_computer(url: &str) -> bool {
    match host_of(url) {
        Some(host) => {
            host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
        }
        None => false,
    }
}

/// `text` with every address in it (`scheme://...`) reduced to its scheme and host, whatever it
/// holds: user info, port, path or query can carry an access key.
pub fn reduce_urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at);
        let scheme_len = before
            .chars()
            .rev()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
            .map(char::len_utf8)
            .sum::<usize>();
        let (head, scheme) = before.split_at(before.len() - scheme_len);
        out.push_str(head);
        let tail = &after[3..];
        let end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')' | '`'))
            .unwrap_or(tail.len());
        let address = format!("{scheme}://{}", &tail[..end]);
        match host_of(&address) {
            Some(host) => {
                out.push_str(scheme);
                out.push_str("://");
                out.push_str(&host);
            }
            None => out.push_str("<endpoint>"),
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}
