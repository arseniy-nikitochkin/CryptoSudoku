//! The built binary: usage, help, exit codes, and what it sends to an endpoint of the same
//! computer (a closed port, or a fake node on 127.0.0.1). Never a real network.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::{Arc, Mutex};

use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;

const DEVNET_HASH: &str = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_HASH: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SECRETS: [&str; 4] = ["uSeR1nf0", "p4ssW0rd", "s3cretpath", "4pikey"];

struct Home(PathBuf);
impl Home {
    fn new(tag: &str) -> Self {
        let p =
            std::env::temp_dir().join(format!("sudoku-bounty-bin-{}-{tag}", std::process::id()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A node that answers `getGenesisHash` with `hash` and refuses everything else, and keeps the
/// text of every request.
struct FakeNode {
    url: String,
    requests: Arc<Mutex<Vec<String>>>,
}

fn fake_node(hash: &'static str) -> FakeNode {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let requests: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = requests.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let log = log.clone();
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                let (head_end, length) = loop {
                    let Ok(n) = stream.read(&mut chunk) else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                        let length = head
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:"))
                            .and_then(|v| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        break (i + 4, length);
                    }
                };
                while buf.len() < head_end + length {
                    let Ok(n) = stream.read(&mut chunk) else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                let body = String::from_utf8_lossy(&buf[head_end..]).into_owned();
                let reply = if body.contains("getGenesisHash") {
                    format!(r#"{{"jsonrpc":"2.0","result":"{hash}","id":1}}"#)
                } else {
                    r#"{"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"},"id":1}"#.to_string()
                };
                lock(&log).push(body);
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                    reply.len()
                );
            });
        }
    });
    FakeNode {
        url: format!("http://127.0.0.1:{port}"),
        requests,
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl FakeNode {
    fn requests(&self) -> Vec<String> {
        lock(&self.requests).clone()
    }
    fn assert_never_asked_to_send(&self) {
        for r in self.requests() {
            assert!(
                !r.contains("sendTransaction") && !r.contains("simulateTransaction"),
                "a transaction reached the node: {r}"
            );
        }
    }
}

fn closed_port_url() -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    drop(l);
    format!("http://127.0.0.1:{port}")
}

fn key_file(home: &Home, name: &str) -> (PathBuf, Address) {
    let key = Keypair::new();
    let path = home.0.join(name);
    std::fs::write(
        &path,
        serde_json::to_string(&key.to_bytes().to_vec()).unwrap(),
    )
    .unwrap();
    (path, key.pubkey())
}

fn bin(home: &Home, args: &[&str], env_url: Option<&str>) -> Output {
    let mut c = Command::new(env!("CARGO_BIN_EXE_sudoku-bounty"));
    c.args(args)
        .env_clear()
        .env("HOME", &home.0)
        .current_dir(&home.0);
    if let Some(u) = env_url {
        c.env("SUDOKU_BOUNTY_RPC_URL", u);
    }
    c.output().expect("the binary runs")
}

fn text(o: &Output) -> String {
    format!(
        "{}\n{}",
        String::from_utf8_lossy(&o.stdout),
        String::from_utf8_lossy(&o.stderr)
    )
}

fn code(o: &Output) -> i32 {
    o.status.code().unwrap_or(-1)
}

fn p(path: &Path) -> &str {
    path.to_str().unwrap()
}

const SUBCOMMANDS: [&str; 9] = [
    "create",
    "commit",
    "reveal",
    "claim",
    "close",
    "recover-rent",
    "status",
    "list",
    "prune",
];

#[test]
fn no_arguments_is_wrong_usage_with_the_usage_on_standard_error() {
    let h = Home::new("noargs");
    let o = bin(&h, &[], None);
    assert_eq!(code(&o), 2, "{}", text(&o));
    assert!(!o.stderr.is_empty());
    assert!(o.stdout.is_empty(), "usage is not a result");
}

#[test]
fn help_lists_every_subcommand_and_exits_0() {
    let h = Home::new("help");
    let o = bin(&h, &["--help"], None);
    assert_eq!(code(&o), 0, "{}", text(&o));
    let out = String::from_utf8_lossy(&o.stdout).to_string();
    for sub in SUBCOMMANDS.iter().chain(["e2e"].iter()) {
        assert!(out.contains(sub), "`{sub}` is in the help\n{out}");
    }
}

#[test]
fn every_subcommand_has_help() {
    let h = Home::new("subhelp");
    let want = [
        ("create", "--prize"),
        ("commit", "--solution"),
        ("reveal", "--no-wait"),
        ("claim", "--solver"),
        ("close", "--keypair"),
        ("recover-rent", "--keypair"),
        ("status", "--solver"),
        ("list", "--phase"),
        ("prune", "--store"),
        ("e2e", "--asset"),
    ];
    for (sub, option) in want {
        let o = bin(&h, &[sub, "--help"], None);
        assert_eq!(code(&o), 0, "{sub}\n{}", text(&o));
        assert!(
            String::from_utf8_lossy(&o.stdout).contains(option),
            "`{sub} --help` names {option}\n{}",
            text(&o)
        );
    }
}

#[test]
fn an_unknown_subcommand_or_option_is_wrong_usage() {
    let h = Home::new("unknown");
    assert_eq!(code(&bin(&h, &["frobnicate"], None)), 2);
    assert_eq!(code(&bin(&h, &["list", "--frobnicate"], None)), 2);
    assert_eq!(code(&bin(&h, &["list", "--phase", "midnight"], None)), 2);
    assert_eq!(
        code(&bin(
            &h,
            &["e2e", "--asset", "dogecoin", "--keypair", "x"],
            None
        )),
        2
    );
}

#[test]
fn a_signing_subcommand_without_a_keypair_is_wrong_usage_and_reaches_no_node() {
    let h = Home::new("nokey");
    let node = fake_node(DEVNET_HASH);
    let bounty = Address::new_from_array([4; 32]).to_string();
    let sol = h.0.join("s.txt");
    std::fs::write(&sol, "1234341221434321").unwrap();
    let cases: Vec<Vec<&str>> = vec![
        vec![
            "create",
            "--board",
            "1234",
            "--prize",
            "1",
            "--winners",
            "1",
            "--commit-for",
            "90s",
            "--reveal-for",
            "1h",
        ],
        vec!["commit", &bounty, "--solution", p(&sol)],
        vec!["reveal", &bounty],
        vec!["claim", &bounty],
        vec!["close", &bounty],
        vec!["recover-rent", &bounty],
        vec!["e2e", "--asset", "sol"],
    ];
    for mut args in cases {
        args.extend(["--url", &node.url]);
        let o = bin(&h, &args, None);
        assert_eq!(code(&o), 2, "{}\n{}", args[0], text(&o));
        assert!(text(&o).contains("keypair"), "{}", text(&o));
    }
    assert!(
        node.requests().is_empty(),
        "nothing is asked of a node before the arguments are whole"
    );
}

fn create_args(key: &str) -> Vec<&str> {
    vec![
        "create",
        "--keypair",
        key,
        "--board",
        ".23.34.22.41.12.",
        "--prize",
        "0.001",
        "--winners",
        "1",
        "--commit-for",
        "90s",
        "--reveal-for",
        "1h",
    ]
}

#[test]
fn nothing_is_sent_to_a_node_whose_genesis_hash_is_mainnet_betas() {
    let h = Home::new("mainnet");
    let node = fake_node(MAINNET_HASH);
    let (key, _) = key_file(&h, "key.json");
    let mut args = create_args(p(&key));
    args.extend(["--url", &node.url]);
    let o = bin(&h, &args, None);
    assert_eq!(code(&o), 1, "{}", text(&o));
    assert!(text(&o).to_lowercase().contains("mainnet"), "{}", text(&o));
    assert!(
        node.requests().iter().any(|r| r.contains("getGenesisHash")),
        "it asked for the hash"
    );
    node.assert_never_asked_to_send();
    assert!(!String::from_utf8_lossy(&o.stdout).contains("signature:"));
}

#[test]
fn the_endpoint_may_come_from_the_environment() {
    let h = Home::new("env");
    let node = fake_node(MAINNET_HASH);
    let (key, _) = key_file(&h, "key.json");
    let o = bin(&h, &create_args(p(&key)), Some(&node.url));
    assert_eq!(code(&o), 1, "{}", text(&o));
    assert!(
        node.requests().iter().any(|r| r.contains("getGenesisHash")),
        "the environment's endpoint was used"
    );
}

#[test]
fn the_url_beats_the_environment() {
    let h = Home::new("flag");
    let node = fake_node(MAINNET_HASH);
    let closed = closed_port_url();
    let (key, _) = key_file(&h, "key.json");
    let mut args = create_args(p(&key));
    args.extend(["--url", &node.url]);
    let o = bin(&h, &args, Some(&closed));
    assert_eq!(code(&o), 1);
    assert!(
        node.requests().iter().any(|r| r.contains("getGenesisHash")),
        "the flag's endpoint was used: {}",
        text(&o)
    );
    assert!(
        text(&o).to_lowercase().contains("mainnet"),
        "it got the answer, not a connection error\n{}",
        text(&o)
    );
}

#[test]
fn e2e_is_refused_on_mainnet_betas_hash_even_on_this_computer() {
    let h = Home::new("e2emain");
    let node = fake_node(MAINNET_HASH);
    let (key, _) = key_file(&h, "key.json");
    let dir = h.0.join("run");
    let o = bin(
        &h,
        &[
            "e2e",
            "--asset",
            "sol",
            "--keypair",
            p(&key),
            "--dir",
            p(&dir),
            "--url",
            &node.url,
        ],
        None,
    );
    assert_eq!(code(&o), 1, "{}", text(&o));
    node.assert_never_asked_to_send();
    assert!(
        !dir.exists() || std::fs::read_dir(&dir).unwrap().next().is_none(),
        "no wallet was made"
    );
}

#[test]
fn a_node_that_cannot_be_reached_ends_a_signing_command_at_once_with_exit_1_and_no_key_in_the_output(
) {
    let h = Home::new("closed");
    let (key, _) = key_file(&h, "key.json");
    let port_url = closed_port_url();
    let url = port_url.replacen("http://", "http://uSeR1nf0:p4ssW0rd@", 1) + "/s3cretpath?k=4pikey";
    let mut args = create_args(p(&key));
    args.extend(["--url", &url]);
    let o = bin(&h, &args, None);
    assert_eq!(code(&o), 1, "{}", text(&o));
    for s in SECRETS {
        assert!(
            !text(&o).contains(s),
            "`{s}` is in the output\n{}",
            text(&o)
        );
    }
    // From the environment as well.
    let o = bin(&h, &create_args(p(&key)), Some(&url));
    assert_eq!(code(&o), 1, "{}", text(&o));
    for s in SECRETS {
        assert!(
            !text(&o).contains(s),
            "`{s}` is in the output\n{}",
            text(&o)
        );
    }
}

#[test]
fn a_solution_as_an_argument_is_refused_and_not_repeated() {
    let h = Home::new("solarg");
    let node = fake_node(DEVNET_HASH);
    let (key, _) = key_file(&h, "key.json");
    let bounty = Address::new_from_array([4; 32]).to_string();
    let solution = "1234341221434321";
    let o = bin(
        &h,
        &[
            "commit",
            &bounty,
            "--keypair",
            p(&key),
            "--solution",
            solution,
            "--url",
            &node.url,
        ],
        None,
    );
    assert!(code(&o) == 1 || code(&o) == 2, "{}", text(&o));
    assert!(!text(&o).contains(solution), "{}", text(&o));
    node.assert_never_asked_to_send();
}

#[test]
fn a_bad_amount_is_refused_with_a_code_for_wrong_usage_or_failure() {
    let h = Home::new("amount");
    let node = fake_node(DEVNET_HASH);
    let (key, _) = key_file(&h, "key.json");
    for prize in ["abc", "-1", "1e3", "0", "1,5", "0.0000000001"] {
        let prize_arg = format!("--prize={prize}");
        let mut args = create_args(p(&key));
        args.retain(|a| *a != "--prize" && *a != "0.001");
        args.push(&prize_arg);
        args.extend(["--url", &node.url]);
        let o = bin(&h, &args, None);
        assert!(code(&o) == 1 || code(&o) == 2, "`{prize}`\n{}", text(&o));
    }
    node.assert_never_asked_to_send();
}
