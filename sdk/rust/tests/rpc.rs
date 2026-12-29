//! `RpcTransport` against a small HTTP server on `127.0.0.1`, written with the standard library
//! only. The requests are compared with the JSON-RPC methods of the Solana node's documentation;
//! the answers are written as a node writes them.
//!
//! The server answers every request from a script: a queue of replies, or a handler that looks at
//! the request. It records every request, so that a test can check what was sent and how often.

use std::collections::VecDeque;
use std::io::{Read as _, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};
use solana_address::Address;
use solana_hash::Hash;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_signature::Signature;
use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;
use sudoku_bounty_sdk::*;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

// ------------------------------------------------------------------------------ the server

#[derive(Clone, Debug)]
struct Recorded {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    body: Value,
}

impl Recorded {
    fn rpc_method(&self) -> String {
        self.body["method"].as_str().unwrap_or("").to_string()
    }
    fn params(&self) -> Value {
        self.body["params"].clone()
    }
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

enum Reply {
    /// 200 with a JSON-RPC result, the request's id echoed.
    Result(Value),
    /// 200 with a JSON-RPC error.
    RpcError {
        code: i64,
        message: String,
        data: Option<Value>,
    },
    /// An HTTP status with headers and a body.
    Http {
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
    },
    /// 200 with this text, JSON or not.
    Text(String),
    /// The connection closes without a byte.
    Close,
    /// The headers promise more than is sent, then the connection closes.
    Truncated,
    /// 200 with a JSON-RPC result that is a string of this many bytes.
    Big(usize),
}

fn http(status: u16, headers: Vec<(&str, &str)>, body: &str) -> Reply {
    Reply::Http {
        status,
        headers: headers
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        body: body.to_string(),
    }
}

type Handler = Box<dyn Fn(&Recorded) -> Reply + Send + Sync>;

struct Shared {
    queue: Mutex<VecDeque<Reply>>,
    handler: Mutex<Option<Handler>>,
    requests: Mutex<Vec<Recorded>>,
    stop: AtomicBool,
}

struct Server {
    addr: SocketAddr,
    shared: Arc<Shared>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn fill(stream: &mut TcpStream, buf: &mut Vec<u8>) -> Option<()> {
    let mut chunk = [0u8; 8192];
    let n = stream.read(&mut chunk).ok()?;
    if n == 0 {
        return None;
    }
    buf.extend_from_slice(&chunk[..n]);
    Some(())
}

fn read_request(stream: &mut TcpStream) -> Option<Recorded> {
    let mut buf = Vec::new();
    let header_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        fill(stream, &mut buf)?;
    };
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.lines();
    let mut first = lines.next()?.split_whitespace();
    let method = first.next()?.to_string();
    let target = first.next()?.to_string();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect();
    let mut body = buf[header_end + 4..].to_vec();
    let length = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, v)| v.parse::<usize>().ok());
    let chunked = headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"));
    if let Some(length) = length {
        while body.len() < length {
            fill(stream, &mut body)?;
        }
        body.truncate(length);
    } else if chunked {
        let mut decoded = Vec::new();
        loop {
            while !body.windows(2).any(|w| w == b"\r\n") {
                fill(stream, &mut body)?;
            }
            let line_end = body.windows(2).position(|w| w == b"\r\n")?;
            let size =
                usize::from_str_radix(std::str::from_utf8(&body[..line_end]).ok()?.trim(), 16)
                    .ok()?;
            body.drain(..line_end + 2);
            while body.len() < size + 2 {
                fill(stream, &mut body)?;
            }
            decoded.extend_from_slice(&body[..size]);
            body.drain(..size + 2);
            if size == 0 {
                break;
            }
        }
        body = decoded;
    }
    Some(Recorded {
        method,
        target,
        headers,
        body: serde_json::from_slice(&body).unwrap_or(Value::Null),
    })
}

fn write_http(stream: &mut TcpStream, status: u16, headers: &[(String, String)], body: &[u8]) {
    let mut head = format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn answer(stream: &mut TcpStream, request: &Recorded, reply: Reply) {
    let id = request.body["id"].clone();
    match reply {
        Reply::Result(result) => {
            let body = json!({"jsonrpc": "2.0", "result": result, "id": id}).to_string();
            write_http(stream, 200, &[], body.as_bytes());
        }
        Reply::RpcError {
            code,
            message,
            data,
        } => {
            let mut error = json!({"code": code, "message": message});
            if let Some(data) = data {
                error["data"] = data;
            }
            let body = json!({"jsonrpc": "2.0", "error": error, "id": id}).to_string();
            write_http(stream, 200, &[], body.as_bytes());
        }
        Reply::Http {
            status,
            headers,
            body,
        } => write_http(stream, status, &headers, body.as_bytes()),
        Reply::Text(text) => write_http(stream, 200, &[], text.as_bytes()),
        Reply::Close => {}
        Reply::Truncated => {
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{\"jsonrpc\":",
            );
            let _ = stream.flush();
        }
        Reply::Big(len) => {
            let head = format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":\"");
            let total = head.len() + len + 2;
            let _ = stream.write_all(
                format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n").as_bytes(),
            );
            let _ = stream.write_all(head.as_bytes());
            let block = vec![b'A'; 64 * 1024];
            let mut left = len;
            while left > 0 {
                let n = left.min(block.len());
                if stream.write_all(&block[..n]).is_err() {
                    return;
                }
                left -= n;
            }
            let _ = stream.write_all(b"\"}");
            let _ = stream.flush();
        }
    }
}

impl Server {
    fn start() -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
        let addr = listener.local_addr().expect("the address");
        let shared = Arc::new(Shared {
            queue: Mutex::new(VecDeque::new()),
            handler: Mutex::new(None),
            requests: Mutex::new(Vec::new()),
            stop: AtomicBool::new(false),
        });
        let accepting = shared.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if accepting.stop.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(mut stream) = stream else { continue };
                let shared = accepting.clone();
                std::thread::spawn(move || {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                    // Every answer says "Connection: close", so one request per connection.
                    if let Some(request) = read_request(&mut stream) {
                        lock(&shared.requests).push(request.clone());
                        let reply = match &*lock(&shared.handler) {
                            Some(handler) => handler(&request),
                            None => lock(&shared.queue)
                                .pop_front()
                                .unwrap_or_else(|| http(500, vec![], "the script is empty")),
                        };
                        answer(&mut stream, &request, reply);
                    }
                });
            }
        });
        Server { addr, shared }
    }

    fn url(&self) -> String {
        format!("http://{}/", self.addr)
    }

    fn url_with(&self, path_and_query: &str) -> String {
        format!("http://{}{path_and_query}", self.addr)
    }

    fn reply(&self, reply: Reply) -> &Self {
        lock(&self.shared.queue).push_back(reply);
        self
    }

    fn handler(&self, handler: impl Fn(&Recorded) -> Reply + Send + Sync + 'static) {
        *lock(&self.shared.handler) = Some(Box::new(handler));
    }

    fn requests(&self) -> Vec<Recorded> {
        lock(&self.shared.requests).clone()
    }

    fn only_request(&self) -> Recorded {
        let all = self.requests();
        assert_eq!(
            all.len(),
            1,
            "expected one request, got {}: {all:#?}",
            all.len()
        );
        all[0].clone()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.addr);
    }
}

/// Runs a call on a thread, and fails the test when it does not end within ten seconds.
fn within<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(Duration::from_secs(10))
        .expect("the transport call did not end within 10 seconds")
}

// ------------------------------------------------------------------------------- helpers

fn addr(n: u8) -> Address {
    Address::new_from_array([n; 32])
}

fn confirmed() -> ReadOptions {
    ReadOptions {
        commitment: Commitment::Confirmed,
        min_context_slot: None,
    }
}

type AccountsAnswer = Result<Read<Vec<Option<AccountSnapshot>>>, ReadError>;

fn accounts(t: &RpcTransport, addresses: Vec<Address>, options: ReadOptions) -> AccountsAnswer {
    let t = t.clone();
    within(move || t.get_accounts(&addresses, options))
}

fn account_json(owner: &Address, lamports: u64, data: &[u8]) -> Value {
    json!({
        "data": [B64.encode(data), "base64"],
        "executable": false,
        "lamports": lamports,
        "owner": owner.to_string(),
        "rentEpoch": u64::MAX,
        "space": data.len()
    })
}

fn without_id(r: &Recorded) -> Value {
    let mut body = r.body.clone();
    assert!(
        body["id"].is_number() || body["id"].is_string(),
        "the request has no id: {body}"
    );
    if let Some(o) = body.as_object_mut() {
        o.remove("id");
    }
    body
}

fn signed_transaction() -> (Transaction, Vec<u8>) {
    let payer = Keypair::new();
    let ix = Instruction::new_with_bytes(
        PROGRAM_ID,
        &[2, 1, 2, 3],
        vec![AccountMeta::new(Signer::pubkey(&payer), true)],
    );
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&Signer::pubkey(&payer)),
        &[&payer],
        Hash::from([9u8; 32]),
    );
    let mut wire = vec![1u8];
    wire.extend_from_slice(tx.signatures[0].as_ref());
    wire.extend_from_slice(&tx.message_data());
    (tx, wire)
}

fn send(
    t: &RpcTransport,
    tx: Transaction,
    simulate: bool,
    min: Option<u64>,
) -> Result<(), SendError> {
    let t = t.clone();
    within(move || {
        t.send_transaction(
            &tx,
            SendOptions {
                simulate,
                min_context_slot: min,
            },
        )
    })
}

// ----------------------------------------------------------------------------- the requests

#[test]
fn get_accounts_asks_get_multiple_accounts_with_the_commitment_and_the_slot() {
    for (commitment, name) in [
        (Commitment::Processed, "processed"),
        (Commitment::Confirmed, "confirmed"),
        (Commitment::Finalized, "finalized"),
    ] {
        for min in [None, Some(777u64)] {
            let server = Server::start();
            server.reply(Reply::Result(
                json!({"context": {"slot": 900}, "value": [null, null]}),
            ));
            let t = RpcTransport::new(server.url());
            accounts(
                &t,
                vec![addr(1), addr(2)],
                ReadOptions {
                    commitment,
                    min_context_slot: min,
                },
            )
            .expect("an answer");
            let request = server.only_request();
            assert_eq!(request.method, "POST");
            assert_eq!(request.target, "/");
            assert!(request
                .header("content-type")
                .is_some_and(|v| v.contains("application/json")));
            let mut options = json!({"commitment": name, "encoding": "base64"});
            if let Some(slot) = min {
                options["minContextSlot"] = json!(slot);
            }
            assert_eq!(
                without_id(&request),
                json!({
                    "jsonrpc": "2.0",
                    "method": "getMultipleAccounts",
                    "params": [[addr(1).to_string(), addr(2).to_string()], options]
                })
            );
        }
    }
}

#[test]
fn get_program_accounts_asks_with_context_and_the_filters() {
    let server = Server::start();
    server.reply(Reply::Result(json!({"context": {"slot": 5}, "value": []})));
    let t = RpcTransport::new(server.url());
    let creator = addr(7);
    let program = PROGRAM_ID;
    let filters = vec![
        AccountFilter::DataSize(536),
        AccountFilter::Bytes {
            offset: 12,
            bytes: creator.to_bytes().to_vec(),
        },
    ];
    let options = ReadOptions {
        commitment: Commitment::Confirmed,
        min_context_slot: Some(40),
    };
    within(move || t.get_program_accounts(&program, &filters, options)).expect("an answer");
    let request = server.only_request();
    assert_eq!(request.rpc_method(), "getProgramAccounts");
    let params = request.params();
    assert_eq!(params[0], json!(program.to_string()));
    let o = &params[1];
    assert_eq!(o["commitment"], "confirmed");
    assert_eq!(o["encoding"], "base64");
    assert_eq!(o["withContext"], true, "the answer must carry its slot");
    assert_eq!(o["minContextSlot"], 40);
    let f = o["filters"].as_array().expect("filters");
    assert_eq!(f.len(), 2);
    assert_eq!(f[0], json!({"dataSize": 536}));
    let memcmp = &f[1]["memcmp"];
    assert_eq!(memcmp["offset"], 12);
    // The bytes as base58 (the default) or as base64, said so.
    let text = memcmp["bytes"].as_str().expect("bytes");
    let decoded: Vec<u8> = match memcmp["encoding"].as_str() {
        None | Some("base58") => Address::from_str(text).expect("base58").to_bytes().to_vec(),
        Some("base64") => B64.decode(text).expect("base64"),
        Some(other) => panic!("encoding {other}"),
    };
    assert_eq!(decoded, creator.to_bytes());
    assert_eq!(params.as_array().map(Vec::len), Some(2));
}

#[test]
fn get_latest_blockhash_asks_at_the_commitment() {
    for (commitment, name) in [
        (Commitment::Processed, "processed"),
        (Commitment::Confirmed, "confirmed"),
        (Commitment::Finalized, "finalized"),
    ] {
        let server = Server::start();
        server.reply(Reply::Result(json!({
            "context": {"slot": 12},
            "value": {"blockhash": Hash::from([3u8; 32]).to_string(), "lastValidBlockHeight": 1_150}
        })));
        let t = RpcTransport::new(server.url());
        let got = within(move || t.get_latest_blockhash(commitment)).expect("an answer");
        assert_eq!(
            got,
            LatestBlockhash {
                blockhash: Hash::from([3u8; 32]),
                last_valid_block_height: 1_150
            }
        );
        assert_eq!(
            without_id(&server.only_request()),
            json!({"jsonrpc": "2.0", "method": "getLatestBlockhash", "params": [{"commitment": name}]})
        );
    }
}

#[test]
fn the_finalized_block_is_read_at_finalized_commitment_from_a_documented_method() {
    let (slot, height) = (4_242u64, 3_999u64);
    let server = Server::start();
    server.handler(move |r| match r.rpc_method().as_str() {
        "getEpochInfo" => Reply::Result(json!({
            "absoluteSlot": slot, "blockHeight": height, "epoch": 3,
            "slotIndex": 10, "slotsInEpoch": 432_000, "transactionCount": 99
        })),
        "getBlockHeight" => Reply::Result(json!(height)),
        "getSlot" => Reply::Result(json!(slot)),
        "getLatestBlockhash" => Reply::Result(json!({
            "context": {"slot": slot},
            "value": {"blockhash": Hash::from([4u8; 32]).to_string(), "lastValidBlockHeight": height + 150}
        })),
        _ => Reply::RpcError {
            code: -32601,
            message: "Method not found".into(),
            data: None,
        },
    });
    let t = RpcTransport::new(server.url());
    let got = within(move || t.get_finalized_block()).expect("an answer");
    assert_eq!(
        got,
        FinalizedBlock {
            block_height: height,
            slot
        }
    );
    let requests = server.requests();
    let mut methods: Vec<String> = requests.iter().map(Recorded::rpc_method).collect();
    for r in &requests {
        let params = r.params();
        assert!(
            params.to_string().contains("\"finalized\""),
            "{}: not asked at finalized commitment: {params}",
            r.rpc_method()
        );
    }
    methods.sort();
    let before = methods.len();
    methods.dedup();
    assert_eq!(
        methods.len(),
        before,
        "a method was asked twice: {methods:?}"
    );
    assert!(
        requests.len() <= 2,
        "{} requests for one block",
        requests.len()
    );
}

#[test]
fn send_transaction_asks_for_no_resend_and_a_simulation_only_when_told_to() {
    for (simulate, min) in [
        (true, None),
        (true, Some(55u64)),
        (false, None),
        (false, Some(55)),
    ] {
        let (tx, wire) = signed_transaction();
        let signature = tx.signatures[0];
        let server = Server::start();
        server.reply(Reply::Result(json!(signature.to_string())));
        let t = RpcTransport::new(server.url());
        send(&t, tx, simulate, min).expect("accepted");
        let request = server.only_request();
        assert_eq!(request.rpc_method(), "sendTransaction");
        let params = request.params();
        assert_eq!(
            params[0],
            json!(B64.encode(&wire)),
            "the transaction's wire bytes"
        );
        let o = params[1].as_object().expect("options");
        assert_eq!(o["encoding"], "base64");
        assert_eq!(o["maxRetries"], 0, "the node must not resend by itself");
        assert_eq!(o["skipPreflight"], !simulate);
        if simulate {
            assert_eq!(o["preflightCommitment"], "confirmed");
        } else if let Some(c) = o.get("preflightCommitment") {
            assert_eq!(c, "confirmed");
        }
        match min {
            Some(slot) => assert_eq!(o["minContextSlot"], slot),
            None => assert!(!o.contains_key("minContextSlot")),
        }
        let known = [
            "encoding",
            "maxRetries",
            "skipPreflight",
            "preflightCommitment",
            "minContextSlot",
        ];
        assert!(o.keys().all(|k| known.contains(&k.as_str())), "{o:?}");
        assert_eq!(params.as_array().map(Vec::len), Some(2));
    }
}

#[test]
fn get_signature_statuses_searches_the_transaction_history() {
    let server = Server::start();
    server.reply(Reply::Result(
        json!({"context": {"slot": 3}, "value": [null, null]}),
    ));
    let t = RpcTransport::new(server.url());
    let (a, b) = (Signature::from([1u8; 64]), Signature::from([2u8; 64]));
    within(move || t.get_signature_statuses(&[a, b])).expect("an answer");
    assert_eq!(
        without_id(&server.only_request()),
        json!({
            "jsonrpc": "2.0",
            "method": "getSignatureStatuses",
            "params": [[a.to_string(), b.to_string()], {"searchTransactionHistory": true}]
        })
    );
}

#[test]
fn get_recent_prioritization_fees_names_the_accounts() {
    let server = Server::start();
    server.reply(Reply::Result(json!([])));
    let t = RpcTransport::new(server.url());
    within(move || t.get_recent_prioritization_fees(&[addr(5)])).expect("an answer");
    assert_eq!(
        without_id(&server.only_request()),
        json!({"jsonrpc": "2.0", "method": "getRecentPrioritizationFees", "params": [[addr(5).to_string()]]})
    );
}

// ------------------------------------------------------------------------------ the answers

#[test]
fn accounts_are_decoded_in_the_order_asked_and_a_missing_one_is_none() {
    let server = Server::start();
    let (owner, data) = (PROGRAM_ID, vec![1u8, 2, 3, 250]);
    server.reply(Reply::Result(json!({
        "context": {"apiVersion": "2.0.0", "slot": 31_337},
        "value": [account_json(&owner, 1_234_567, &data), null, account_json(&addr(9), 0, &[])]
    })));
    let t = RpcTransport::new(server.url());
    let got = accounts(&t, vec![addr(1), addr(2), addr(3)], confirmed()).expect("an answer");
    assert_eq!(got.context_slot, 31_337);
    assert_eq!(got.value.len(), 3);
    assert_eq!(
        got.value[0],
        Some(AccountSnapshot {
            address: addr(1),
            owner,
            lamports: 1_234_567,
            data
        })
    );
    assert_eq!(got.value[1], None, "a missing account");
    assert_eq!(
        got.value[2],
        Some(AccountSnapshot {
            address: addr(3),
            owner: addr(9),
            lamports: 0,
            data: Vec::new()
        })
    );
}

#[test]
fn a_hundred_accounts_go_in_one_request() {
    let server = Server::start();
    let value: Vec<Value> = (0..100).map(|_| Value::Null).collect();
    server.reply(Reply::Result(
        json!({"context": {"slot": 1}, "value": value}),
    ));
    let t = RpcTransport::new(server.url());
    let addresses: Vec<Address> = (0..100u8).map(addr).collect();
    let got = accounts(&t, addresses, confirmed()).expect("an answer");
    assert_eq!(got.value.len(), 100);
    assert_eq!(
        server.only_request().params()[0].as_array().map(Vec::len),
        Some(100)
    );
}

#[test]
fn program_accounts_are_decoded_with_their_addresses_and_the_slot() {
    let server = Server::start();
    server.reply(Reply::Result(json!({
        "context": {"slot": 88},
        "value": [
            {"pubkey": addr(4).to_string(), "account": account_json(&PROGRAM_ID, 5, &[7, 7])},
            {"pubkey": addr(5).to_string(), "account": account_json(&PROGRAM_ID, 6, &[])}
        ]
    })));
    let t = RpcTransport::new(server.url());
    let got =
        within(move || t.get_program_accounts(&PROGRAM_ID, &[], confirmed())).expect("an answer");
    assert_eq!(got.context_slot, 88);
    assert_eq!(
        got.value,
        vec![
            AccountSnapshot {
                address: addr(4),
                owner: PROGRAM_ID,
                lamports: 5,
                data: vec![7, 7]
            },
            AccountSnapshot {
                address: addr(5),
                owner: PROGRAM_ID,
                lamports: 6,
                data: Vec::new()
            }
        ]
    );
}

#[test]
fn recent_prioritization_fees_keep_the_order_of_the_answer() {
    let server = Server::start();
    server.reply(Reply::Result(json!([
        {"slot": 1, "prioritizationFee": 0},
        {"slot": 2, "prioritizationFee": 5_000},
        {"slot": 3, "prioritizationFee": 1_000_000_000_000u64}
    ])));
    let t = RpcTransport::new(server.url());
    let got = within(move || t.get_recent_prioritization_fees(&[addr(1)])).expect("an answer");
    assert_eq!(got, vec![0, 5_000, 1_000_000_000_000]);
}

fn statuses(values: Vec<Value>, asked: usize) -> SignatureStatuses {
    let server = Server::start();
    server.reply(Reply::Result(
        json!({"context": {"slot": 700}, "value": values}),
    ));
    let t = RpcTransport::new(server.url());
    let signatures: Vec<Signature> = (0..asked as u8).map(|n| Signature::from([n; 64])).collect();
    within(move || t.get_signature_statuses(&signatures)).expect("an answer")
}

fn status_json(err: Value, confirmation: &str) -> Value {
    json!({"slot": 650, "confirmations": null, "err": err, "status": {"Ok": null}, "confirmationStatus": confirmation})
}

#[test]
fn a_status_without_an_error_a_missing_one_and_each_level_are_decoded() {
    let got = statuses(
        vec![
            status_json(Value::Null, "processed"),
            status_json(Value::Null, "confirmed"),
            status_json(Value::Null, "finalized"),
            Value::Null,
        ],
        4,
    );
    assert_eq!(got.context_slot, 700);
    let levels: Vec<_> = got
        .statuses
        .iter()
        .map(|s| s.as_ref().map(|s| (s.slot, s.commitment, s.error.clone())))
        .collect();
    assert_eq!(
        levels,
        vec![
            Some((650, Commitment::Processed, None)),
            Some((650, Commitment::Confirmed, None)),
            Some((650, Commitment::Finalized, None)),
            None
        ]
    );
}

#[test]
fn a_custom_error_is_decoded_with_its_instruction_and_the_programs_error() {
    let got = statuses(
        vec![status_json(
            json!({"InstructionError": [2, {"Custom": 6014}]}),
            "confirmed",
        )],
        1,
    );
    let failure = got.statuses[0]
        .clone()
        .expect("a status")
        .error
        .expect("an error");
    assert_eq!(failure.instruction, Some(2));
    assert_eq!(failure.program_error(), Some(ProgramError::CommitClosed));
    assert_eq!(
        failure.error,
        Some(TransactionError::InstructionError(
            2,
            solana_instruction::error::InstructionError::Custom(6014)
        ))
    );
    assert!(!failure.text.is_empty());
}

#[test]
fn fieldless_errors_are_decoded() {
    let got = statuses(
        vec![
            status_json(json!("BlockhashNotFound"), "confirmed"),
            status_json(json!("AlreadyProcessed"), "confirmed"),
            status_json(
                json!({"InstructionError": [1, "ComputationalBudgetExceeded"]}),
                "confirmed",
            ),
            status_json(
                json!({"InstructionError": [4, "ProgramFailedToComplete"]}),
                "confirmed",
            ),
        ],
        4,
    );
    let errors: Vec<TransactionFailure> = got
        .statuses
        .iter()
        .map(|s| s.clone().expect("a status").error.expect("an error"))
        .collect();
    assert_eq!(errors[0].error, Some(TransactionError::BlockhashNotFound));
    assert_eq!(errors[0].instruction, None);
    assert_eq!(errors[1].error, Some(TransactionError::AlreadyProcessed));
    assert_eq!(
        errors[2].error,
        Some(TransactionError::InstructionError(
            1,
            solana_instruction::error::InstructionError::ComputationalBudgetExceeded
        ))
    );
    assert_eq!(errors[2].instruction, Some(1));
    assert_eq!(
        errors[3].error,
        Some(TransactionError::InstructionError(
            4,
            solana_instruction::error::InstructionError::ProgramFailedToComplete
        ))
    );
}

#[test]
fn an_error_this_version_does_not_know_keeps_its_instruction_position_and_its_text() {
    let got = statuses(
        vec![
            status_json(
                json!({"InstructionError": [3, {"ASomeDayVariant": 7}]}),
                "confirmed",
            ),
            status_json(
                json!({"InstructionError": [5, "AVariantOfTomorrow"]}),
                "confirmed",
            ),
            status_json(json!("ATopLevelErrorOfTomorrow"), "confirmed"),
        ],
        3,
    );
    let errors: Vec<TransactionFailure> = got
        .statuses
        .iter()
        .map(|s| {
            s.clone()
                .expect("a status")
                .error
                .expect("an error: the transaction failed")
        })
        .collect();
    assert_eq!(errors[0].error, None);
    assert_eq!(errors[0].instruction, Some(3));
    assert!(
        errors[0].text.contains("ASomeDayVariant"),
        "{}",
        errors[0].text
    );
    assert_eq!(errors[1].error, None);
    assert_eq!(errors[1].instruction, Some(5));
    assert_eq!(errors[2].error, None);
    assert_eq!(errors[2].instruction, None);
    assert!(
        errors[2].text.contains("ATopLevelErrorOfTomorrow"),
        "{}",
        errors[2].text
    );
}

#[test]
fn a_status_answer_with_the_wrong_number_of_entries_is_not_taken_for_an_answer() {
    let server = Server::start();
    server.reply(Reply::Result(
        json!({"context": {"slot": 1}, "value": [null]}),
    ));
    let t = RpcTransport::new(server.url());
    let signatures = [Signature::from([1u8; 64]), Signature::from([2u8; 64])];
    let got = within(move || t.get_signature_statuses(&signatures));
    assert!(got.is_err(), "{got:?}");
}

#[test]
fn a_send_that_the_node_took_is_accepted() {
    let (tx, _) = signed_transaction();
    let server = Server::start();
    server.reply(Reply::Result(json!(tx.signatures[0].to_string())));
    let t = RpcTransport::new(server.url());
    assert_eq!(send(&t, tx, false, None), Ok(()));
}

// ------------------------------------------------------------------- failures of the transport

fn failure_of_accounts(reply: Reply) -> (ReadError, usize) {
    let server = Server::start();
    server.reply(reply);
    let t = RpcTransport::new(server.url());
    let error = accounts(&t, vec![addr(1)], confirmed()).expect_err("the read must fail");
    (error, server.requests().len())
}

#[test]
fn http_429_is_the_rate_limit_with_or_without_the_pause_the_node_asks_for() {
    let (error, requests) = failure_of_accounts(http(429, vec![], "slow down"));
    assert_eq!(error.failure, ReadFailure::RateLimited, "{error:?}");
    assert_eq!(error.retry_after, None);
    assert_eq!(requests, 1);

    let (error, requests) = failure_of_accounts(http(429, vec![("Retry-After", "7")], "slow down"));
    assert_eq!(error.failure, ReadFailure::RateLimited, "{error:?}");
    assert_eq!(error.retry_after, Some(Duration::from_secs(7)));
    assert_eq!(requests, 1);
}

#[test]
fn http_statuses_that_a_repeat_cannot_change_are_refusals() {
    for status in [400u16, 401, 403, 404, 405] {
        let (error, requests) = failure_of_accounts(http(status, vec![], "no"));
        assert_eq!(
            error.failure,
            ReadFailure::Refused,
            "HTTP {status}: {error:?}"
        );
        assert_eq!(error.retry_after, None);
        assert_eq!(requests, 1, "HTTP {status}");
    }
}

#[test]
fn http_server_errors_are_unavailable() {
    for status in [500u16, 502, 503, 504] {
        let (error, requests) = failure_of_accounts(http(status, vec![], "down"));
        assert_eq!(
            error.failure,
            ReadFailure::Unavailable,
            "HTTP {status}: {error:?}"
        );
        assert_eq!(requests, 1, "HTTP {status}");
    }
}

#[test]
fn a_node_that_is_behind_or_unhealthy_is_behind() {
    for (code, message) in [
        (-32016, "Minimum context slot has not been reached"),
        (-32005, "Node is unhealthy"),
    ] {
        let (error, requests) = failure_of_accounts(Reply::RpcError {
            code,
            message: message.into(),
            data: Some(json!({"contextSlot": 100})),
        });
        assert_eq!(error.failure, ReadFailure::Behind, "{code}: {error:?}");
        assert_eq!(requests, 1);
    }
}

#[test]
fn requests_the_node_refuses_are_refusals() {
    for (code, message) in [
        (-32600, "Invalid request"),
        (-32601, "Method not found"),
        (-32602, "Invalid params"),
        (-32700, "Parse error"),
    ] {
        let (error, requests) = failure_of_accounts(Reply::RpcError {
            code,
            message: message.into(),
            data: None,
        });
        assert_eq!(error.failure, ReadFailure::Refused, "{code}: {error:?}");
        assert_eq!(requests, 1);
    }
}

#[test]
fn text_that_is_not_json_connections_that_close_and_cut_answers_are_unavailable() {
    for (name, reply) in [
        ("html", Reply::Text("<html>Bad gateway</html>".into())),
        ("empty", Reply::Text(String::new())),
        ("closed", Reply::Close),
        ("cut", Reply::Truncated),
    ] {
        let (error, requests) = failure_of_accounts(reply);
        assert_eq!(error.failure, ReadFailure::Unavailable, "{name}: {error:?}");
        assert_eq!(requests, 1, "{name}");
        assert!(!error.message.is_empty(), "{name}");
    }
}

fn dead_address() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.local_addr().expect("addr")
}

#[test]
fn a_connection_that_cannot_be_made_is_unavailable() {
    let t = RpcTransport::new(format!("http://{}/", dead_address()));
    let error = accounts(&t, vec![addr(1)], confirmed()).expect_err("nobody listens");
    assert_eq!(error.failure, ReadFailure::Unavailable, "{error:?}");
}

#[test]
fn an_answer_above_ten_megabytes_fails_and_does_not_end_the_process() {
    let server = Server::start();
    server.reply(Reply::Big(11 * 1024 * 1024));
    let t = RpcTransport::new(server.url());
    let result = accounts(&t, vec![addr(1)], confirmed());
    let error = result.expect_err("an answer above 10 MB must not be taken");
    assert!(!error.message.is_empty());
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn every_other_read_decodes_the_same_failures() {
    for (reply, expected) in [
        (
            http(429, vec![("Retry-After", "3")], ""),
            ReadFailure::RateLimited,
        ),
        (http(403, vec![], ""), ReadFailure::Refused),
        (http(503, vec![], ""), ReadFailure::Unavailable),
        (
            Reply::RpcError {
                code: -32016,
                message: "behind".into(),
                data: None,
            },
            ReadFailure::Behind,
        ),
    ] {
        let server = Server::start();
        server.reply(reply);
        let t = RpcTransport::new(server.url());
        let error =
            within(move || t.get_latest_blockhash(Commitment::Confirmed)).expect_err("fails");
        assert_eq!(error.failure, expected);
        assert_eq!(server.requests().len(), 1);
    }
    for which in ["fees", "statuses", "program"] {
        let server = Server::start();
        server.reply(http(429, vec![("Retry-After", "3")], ""));
        let t = RpcTransport::new(server.url());
        let error = match which {
            "fees" => {
                within(move || t.get_recent_prioritization_fees(&[addr(1)])).expect_err("fails")
            }
            "statuses" => within(move || t.get_signature_statuses(&[Signature::from([1u8; 64])]))
                .expect_err("fails"),
            _ => within(move || t.get_program_accounts(&PROGRAM_ID, &[], confirmed()))
                .expect_err("fails"),
        };
        assert_eq!(error.failure, ReadFailure::RateLimited, "{which}");
        assert_eq!(error.retry_after, Some(Duration::from_secs(3)), "{which}");
        assert_eq!(server.requests().len(), 1, "{which}");
    }
}

// ------------------------------------------------------------------- failures of a send

#[test]
fn a_failed_simulation_carries_its_error() {
    for (err, instruction, program_error) in [
        (
            json!({"InstructionError": [2, {"Custom": 6014}]}),
            Some(2),
            Some(ProgramError::CommitClosed),
        ),
        (json!("BlockhashNotFound"), None, None),
    ] {
        let (tx, _) = signed_transaction();
        let server = Server::start();
        server.reply(Reply::RpcError {
            code: -32002,
            message: "Transaction simulation failed: Error processing Instruction 2".into(),
            data: Some(json!({"accounts": null, "err": err, "logs": ["Program log: no"], "unitsConsumed": 1500})),
        });
        let t = RpcTransport::new(server.url());
        match send(&t, tx, true, None) {
            Err(SendError::SimulationFailed(failure)) => {
                assert_eq!(failure.instruction, instruction, "{err}");
                assert_eq!(failure.program_error(), program_error, "{err}");
                assert!(failure.error.is_some(), "{err}");
            }
            other => panic!("{err}: expected SimulationFailed, got {other:?}"),
        }
        assert_eq!(server.requests().len(), 1);
    }
}

#[test]
fn a_failed_simulation_with_an_error_not_known_keeps_the_instruction_position() {
    let (tx, _) = signed_transaction();
    let server = Server::start();
    server.reply(Reply::RpcError {
        code: -32002,
        message: "Transaction simulation failed".into(),
        data: Some(json!({"err": {"InstructionError": [6, {"ANewKind": 1}]}, "logs": []})),
    });
    let t = RpcTransport::new(server.url());
    match send(&t, tx, true, None) {
        Err(SendError::SimulationFailed(failure)) => {
            assert_eq!(failure.error, None);
            assert_eq!(failure.instruction, Some(6));
        }
        other => panic!("expected SimulationFailed, got {other:?}"),
    }
}

#[test]
fn a_send_with_no_answer_is_unknown_and_one_the_node_refused_is_not_accepted() {
    for (name, reply) in [
        ("closed", Reply::Close),
        ("cut", Reply::Truncated),
        ("html", Reply::Text("<html>oops</html>".into())),
        ("500", http(500, vec![], "down")),
        ("503", http(503, vec![], "down")),
    ] {
        let (tx, _) = signed_transaction();
        let server = Server::start();
        server.reply(reply);
        let t = RpcTransport::new(server.url());
        let result = send(&t, tx, true, None);
        assert!(
            matches!(result, Err(SendError::Unknown(_))),
            "{name}: {result:?}"
        );
        assert_eq!(
            server.requests().len(),
            1,
            "{name}: a send must be made once"
        );
    }
    for (name, reply) in [
        ("400", http(400, vec![], "bad")),
        ("401", http(401, vec![], "no")),
        ("403", http(403, vec![], "no")),
        ("404", http(404, vec![], "no")),
        ("405", http(405, vec![], "no")),
        (
            "-32600",
            Reply::RpcError {
                code: -32600,
                message: "Invalid request".into(),
                data: None,
            },
        ),
        (
            "-32602",
            Reply::RpcError {
                code: -32602,
                message: "Invalid params".into(),
                data: None,
            },
        ),
    ] {
        let (tx, _) = signed_transaction();
        let server = Server::start();
        server.reply(reply);
        let t = RpcTransport::new(server.url());
        let result = send(&t, tx, true, None);
        // Spec 7.2 does not say whether a refusal of this kind is `Rejected` or `Unknown`; both
        // keep money safe (`Unknown` signs nothing again). What it does say: never accepted, and
        // a send is made once.
        assert!(
            matches!(
                result,
                Err(SendError::Rejected(_)) | Err(SendError::Unknown(_))
            ),
            "{name}: {result:?}"
        );
        assert_eq!(server.requests().len(), 1, "{name}");
    }
}

#[test]
fn a_send_the_node_cannot_take_yet_is_an_error_and_is_made_once() {
    for reply in [
        http(429, vec![], ""),
        Reply::RpcError {
            code: -32016,
            message: "Minimum context slot has not been reached".into(),
            data: None,
        },
        Reply::RpcError {
            code: -32005,
            message: "Node is unhealthy".into(),
            data: None,
        },
    ] {
        let (tx, _) = signed_transaction();
        let server = Server::start();
        server.reply(reply);
        let t = RpcTransport::new(server.url());
        let result = send(&t, tx, true, Some(10));
        assert!(result.is_err(), "{result:?}");
        assert_eq!(server.requests().len(), 1);
    }
}

// ------------------------------------------------------------------------- keys in the URL

const SECRET_PATH: &str = "SECRETPATHKEY0123456789";
const SECRET_QUERY: &str = "SECRETQUERYKEY9876543210";

fn assert_no_secret(what: &str, text: &str) {
    assert!(
        !text.contains(SECRET_PATH),
        "{what} shows the key in the path: {text}"
    );
    assert!(
        !text.contains(SECRET_QUERY),
        "{what} shows the key in the query: {text}"
    );
}

#[test]
fn neither_debug_nor_any_error_shows_a_key_in_the_urls_path_or_query() {
    let target = format!("/v2/{SECRET_PATH}?api-key={SECRET_QUERY}");
    let replies = vec![
        http(429, vec![("Retry-After", "1")], "slow"),
        http(403, vec![], "forbidden"),
        http(500, vec![], "down"),
        Reply::RpcError {
            code: -32016,
            message: "behind".into(),
            data: None,
        },
        Reply::RpcError {
            code: -32602,
            message: "invalid".into(),
            data: None,
        },
        Reply::Text("not json".into()),
        Reply::Close,
        Reply::Truncated,
    ];
    for reply in replies {
        let server = Server::start();
        server.reply(reply);
        let t = RpcTransport::new(server.url_with(&target));
        assert_no_secret("Debug of the transport", &format!("{t:?}"));
        assert_no_secret("alternate Debug of the transport", &format!("{t:#?}"));
        let error = accounts(&t, vec![addr(1)], confirmed()).expect_err("fails");
        assert_no_secret("Display of the error", &error.to_string());
        assert_no_secret("Debug of the error", &format!("{error:?}"));
        assert_no_secret("the message", &error.message);
        let request = server.only_request();
        assert_eq!(
            request.target, target,
            "the transport must use the whole URL it was given"
        );
    }
    let (tx, _) = signed_transaction();
    let server = Server::start();
    server.reply(Reply::Close);
    let t = RpcTransport::new(server.url_with(&target));
    let error = send(&t, tx, true, None).expect_err("fails");
    assert_no_secret("the send error", &format!("{error} {error:?}"));

    let t = RpcTransport::new(format!("http://{}{target}", dead_address()));
    let error = accounts(&t, vec![addr(1)], confirmed()).expect_err("fails");
    assert_no_secret("the connect error", &format!("{error} {error:?}"));
    let (tx, _) = signed_transaction();
    let error = send(&t, tx, true, None).expect_err("fails");
    assert_no_secret("the connect error of a send", &format!("{error} {error:?}"));
}

#[test]
fn a_key_in_the_url_is_sent_to_the_node_and_nowhere_else() {
    let server = Server::start();
    server.reply(Reply::Result(
        json!({"context": {"slot": 1}, "value": [null]}),
    ));
    let target = format!("/v2/{SECRET_PATH}?api-key={SECRET_QUERY}");
    let t = RpcTransport::new(server.url_with(&target));
    accounts(&t, vec![addr(1)], confirmed()).expect("an answer");
    let request = server.only_request();
    assert_eq!(request.target, target);
    assert_no_secret("the body", &request.body.to_string());
    for (k, v) in &request.headers {
        assert_no_secret(&format!("header {k}"), v);
    }
}

#[test]
fn every_call_makes_one_request_whatever_the_answer() {
    let server = Server::start();
    server.reply(Reply::Result(
        json!({"context": {"slot": 1}, "value": [null]}),
    ));
    server.reply(http(500, vec![], ""));
    server.reply(Reply::Close);
    let t = RpcTransport::new(server.url());
    assert!(accounts(&t, vec![addr(1)], confirmed()).is_ok());
    assert_eq!(server.requests().len(), 1);
    assert!(accounts(&t, vec![addr(1)], confirmed()).is_err());
    assert_eq!(server.requests().len(), 2);
    assert!(accounts(&t, vec![addr(1)], confirmed()).is_err());
    assert_eq!(server.requests().len(), 3);
}

#[test]
fn the_http_status_decides_when_the_body_is_a_json_rpc_error_too() {
    // What public nodes send: the 429 with the pause asked for, and an error object in the body.
    let body = r#"{"jsonrpc":"2.0","error":{"code":429,"message":"Too many requests for a specific RPC call"},"id":1}"#;
    let (error, requests) = failure_of_accounts(http(429, vec![("Retry-After", "7")], body));
    assert_eq!(error.failure, ReadFailure::RateLimited, "{error:?}");
    assert_eq!(error.retry_after, Some(Duration::from_secs(7)), "{error:?}");
    assert_eq!(requests, 1);

    // The body would say "behind" or "refused"; the status says otherwise.
    let behind = r#"{"jsonrpc":"2.0","error":{"code":-32016,"message":"behind"},"id":1}"#;
    let refused = r#"{"jsonrpc":"2.0","error":{"code":-32602,"message":"invalid"},"id":1}"#;
    for (status, body, expected) in [
        (403u16, body, ReadFailure::Refused),
        (403, behind, ReadFailure::Refused),
        (503, body, ReadFailure::Unavailable),
        (503, refused, ReadFailure::Unavailable),
    ] {
        let (error, requests) = failure_of_accounts(http(status, vec![], body));
        assert_eq!(error.failure, expected, "HTTP {status}: {error:?}");
        assert_eq!(requests, 1);
    }
}

#[test]
fn a_redirect_is_a_refusal_and_is_not_followed() {
    for status in [301u16, 302] {
        let server = Server::start();
        let location = server.url_with("/moved");
        server.reply(http(status, vec![("Location", location.as_str())], ""));
        server.reply(Reply::Result(
            json!({"context": {"slot": 1}, "value": [null]}),
        ));
        let t = RpcTransport::new(server.url());
        let error = accounts(&t, vec![addr(1)], confirmed()).expect_err("a redirect is no answer");
        assert_eq!(
            error.failure,
            ReadFailure::Refused,
            "HTTP {status}: {error:?}"
        );
        assert_eq!(
            server.requests().len(),
            1,
            "HTTP {status}: the redirect was followed"
        );

        // A send is not repeated at another address either.
        let (tx, _) = signed_transaction();
        let server = Server::start();
        let location = server.url_with("/moved");
        server.reply(http(status, vec![("Location", location.as_str())], ""));
        server.reply(Reply::Result(json!(tx.signatures[0].to_string())));
        let t = RpcTransport::new(server.url());
        let result = send(&t, tx, true, None);
        assert!(result.is_err(), "HTTP {status}: {result:?}");
        assert_eq!(
            server.requests().len(),
            1,
            "HTTP {status}: the send was followed"
        );
    }
}
