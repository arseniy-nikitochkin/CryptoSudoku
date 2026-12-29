//! A transport over a node's JSON-RPC interface.

use std::fmt;
use std::str::FromStr;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use solana_address::Address;
use solana_hash::Hash;
use solana_signature::Signature;
use solana_transaction::Transaction;
use solana_transaction_error::TransactionError;

use crate::error::TransactionFailure;
use crate::transport::*;

/// One request takes at most this long, from connecting to the last byte.
const REQUEST_TIME: Duration = Duration::from_secs(30);
/// The largest answer read. A `getProgramAccounts` over many bounties is large; the default of
/// the HTTP client is 10 MB.
const RESPONSE_LIMIT: u64 = 256 * 1024 * 1024;

/// A [`Transport`] over HTTP to one node.
///
/// It asks the node not to resend by itself, simulates at confirmed commitment, and repeats
/// nothing. The URL may hold an API key: neither `Debug` nor an error message shows more of it
/// than the scheme and the host.
#[derive(Clone)]
pub struct RpcTransport {
    agent: ureq::Agent,
    url: String,
}

impl fmt::Debug for RpcTransport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RpcTransport")
            .field("node", &origin(&self.url))
            .finish_non_exhaustive()
    }
}

/// The scheme and host of a URL, without credentials, port, path or query.
fn origin(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or("");
    let host = host.split(':').next().unwrap_or("");
    if scheme.is_empty() {
        host.to_owned()
    } else {
        format!("{scheme}://{host}")
    }
}

impl RpcTransport {
    /// A transport to the node at `url`, for example `https://api.devnet.solana.com`.
    pub fn new(url: impl Into<String>) -> Self {
        let config = ureq::Agent::config_builder()
            // A node's refusal is an answer to read, not an error.
            .http_status_as_error(false)
            .timeout_global(Some(REQUEST_TIME))
            .max_redirects(0)
            .build();
        Self {
            agent: ureq::Agent::new_with_config(config),
            url: url.into(),
        }
    }

    /// One JSON-RPC call. The result is the `result` member; a JSON-RPC error is returned as one.
    fn call(&self, method: &str, params: Value) -> Result<Value, CallError> {
        let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
        let mut response = self
            .agent
            .post(&self.url)
            .header("content-type", "application/json")
            .send(body.to_string())
            .map_err(|error| CallError::Transport(describe(&error)))?;
        let status = response.status().as_u16();
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            // Seconds only; an HTTP date is not read.
            .and_then(|v| v.trim().parse::<u64>().ok())
            .map(Duration::from_secs);
        // The HTTP status decides before the body: a proxy's or a gateway's text is no answer.
        if !(200..300).contains(&status) {
            return Err(CallError::Http {
                status,
                retry_after,
            });
        }
        let bytes = response
            .body_mut()
            .with_config()
            .limit(RESPONSE_LIMIT)
            .read_to_vec()
            .map_err(|error| CallError::Transport(describe(&error)))?;
        let answer: Option<Value> = serde_json::from_slice(&bytes).ok();
        if let Some(error) = answer.as_ref().and_then(|a| a.get("error")) {
            return Err(CallError::Rpc {
                code: error.get("code").and_then(Value::as_i64).unwrap_or(0),
                message: error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("the node reported an error")
                    .to_owned(),
                data: error.get("data").cloned(),
            });
        }
        answer
            .and_then(|mut a| a.get_mut("result").map(Value::take))
            .ok_or_else(|| CallError::Transport("the answer is not a JSON-RPC result".to_owned()))
    }

    fn read(&self, method: &str, params: Value) -> Result<Value, ReadError> {
        self.call(method, params)
            .map_err(CallError::into_read_error)
    }
}

/// Why a call failed.
enum CallError {
    /// No usable answer, or an answer that is not JSON-RPC.
    Transport(String),
    /// A status other than 2xx, without a JSON-RPC error.
    Http {
        status: u16,
        retry_after: Option<Duration>,
    },
    /// A JSON-RPC error.
    Rpc {
        code: i64,
        message: String,
        data: Option<Value>,
    },
}

/// What went wrong, without the URL: the HTTP client's own text can name it.
fn describe(error: &ureq::Error) -> String {
    match error {
        ureq::Error::Timeout(_) => "the request timed out".to_owned(),
        ureq::Error::Io(_) | ureq::Error::ConnectionFailed | ureq::Error::HostNotFound => {
            "the node could not be reached".to_owned()
        }
        ureq::Error::BadUri(_) => "the node's URL is not valid".to_owned(),
        ureq::Error::BodyExceedsLimit(_) => "the answer is too large".to_owned(),
        _ => "the request failed".to_owned(),
    }
}

impl CallError {
    /// Describes the failure to the repeat logic (spec 7.2 "Failed reads").
    fn into_read_error(self) -> ReadError {
        match self {
            Self::Transport(message) => ReadError::new(ReadFailure::Unavailable, message),
            Self::Http {
                status,
                retry_after,
            } => {
                let failure = match status {
                    429 => ReadFailure::RateLimited,
                    300..=399 | 400 | 401 | 403 | 404 | 405 => ReadFailure::Refused,
                    _ => ReadFailure::Unavailable,
                };
                ReadError {
                    failure,
                    message: format!("the node answered with HTTP status {status}"),
                    retry_after,
                }
            }
            Self::Rpc { code, message, .. } => {
                let failure = match code {
                    -32016 | -32005 => ReadFailure::Behind,
                    -32700 | -32600 | -32601 | -32602 => ReadFailure::Refused,
                    _ => ReadFailure::Unavailable,
                };
                ReadError::new(failure, format!("{message} (code {code})"))
            }
        }
    }
}

fn account_options(options: ReadOptions) -> Value {
    let mut value =
        json!({"commitment": commitment_name(options.commitment), "encoding": "base64"});
    if let Some(slot) = options.min_context_slot {
        value["minContextSlot"] = json!(slot);
    }
    value
}

fn commitment_name(commitment: Commitment) -> &'static str {
    match commitment {
        Commitment::Processed => "processed",
        Commitment::Confirmed => "confirmed",
        Commitment::Finalized => "finalized",
    }
}

fn malformed(what: &str) -> ReadError {
    ReadError::new(
        ReadFailure::Unavailable,
        format!("the node's answer to {what} is malformed"),
    )
}

fn slot_of(result: &Value, what: &str) -> Result<u64, ReadError> {
    result["context"]["slot"]
        .as_u64()
        .ok_or_else(|| malformed(what))
}

fn snapshot(address: Address, info: &Value) -> Option<AccountSnapshot> {
    let data = STANDARD.decode(info["data"].get(0)?.as_str()?).ok()?;
    Some(AccountSnapshot {
        address,
        owner: Address::from_str(info["owner"].as_str()?).ok()?,
        lamports: info["lamports"].as_u64()?,
        data,
    })
}

/// The wire form of a transaction: its signatures, then its message.
fn wire(transaction: &Transaction) -> Vec<u8> {
    let mut out = Vec::new();
    let mut count = transaction.signatures.len();
    // A compact length: seven bits at a time, low first.
    loop {
        let byte = (count & 0x7f) as u8;
        count >>= 7;
        if count == 0 {
            out.push(byte);
            break;
        }
        out.push(byte | 0x80);
    }
    for signature in &transaction.signatures {
        out.extend_from_slice(signature.as_ref());
    }
    out.extend_from_slice(&transaction.message.serialize());
    out
}

/// The failure a node reports as JSON: read as a `TransactionError` when this SDK knows it, kept
/// as text with the instruction's position otherwise.
fn failure_of(value: &Value) -> TransactionFailure {
    if let Ok(error) = serde_json::from_value::<TransactionError>(value.clone()) {
        return TransactionFailure::new(error);
    }
    let instruction = value
        .get("InstructionError")
        .and_then(|e| e.get(0))
        .and_then(Value::as_u64)
        .and_then(|i| u8::try_from(i).ok());
    TransactionFailure::unknown(value.to_string(), instruction)
}

impl Transport for RpcTransport {
    fn get_accounts(
        &self,
        addresses: &[Address],
        options: ReadOptions,
    ) -> Result<Read<Vec<Option<AccountSnapshot>>>, ReadError> {
        let keys: Vec<String> = addresses.iter().map(ToString::to_string).collect();
        let result = self.read(
            "getMultipleAccounts",
            json!([keys, account_options(options)]),
        )?;
        let values = result["value"]
            .as_array()
            .ok_or_else(|| malformed("accounts"))?;
        if values.len() != addresses.len() {
            return Err(malformed("accounts"));
        }
        let mut value = Vec::with_capacity(values.len());
        for (address, info) in addresses.iter().zip(values) {
            value.push(if info.is_null() {
                None
            } else {
                Some(snapshot(*address, info).ok_or_else(|| malformed("accounts"))?)
            });
        }
        Ok(Read {
            value,
            context_slot: slot_of(&result, "accounts")?,
        })
    }

    fn get_program_accounts(
        &self,
        program: &Address,
        filters: &[AccountFilter],
        options: ReadOptions,
    ) -> Result<Read<Vec<AccountSnapshot>>, ReadError> {
        let filters: Vec<Value> = filters
            .iter()
            .map(|filter| match filter {
                AccountFilter::DataSize(size) => json!({"dataSize": size}),
                AccountFilter::Bytes { offset, bytes } => json!({"memcmp": {
                    "offset": offset,
                    "bytes": STANDARD.encode(bytes),
                    "encoding": "base64",
                }}),
            })
            .collect();
        let mut config = account_options(options);
        config["filters"] = json!(filters);
        config["withContext"] = json!(true);
        let result = self.read("getProgramAccounts", json!([program.to_string(), config]))?;
        let entries = result["value"]
            .as_array()
            .ok_or_else(|| malformed("program accounts"))?;
        let mut value = Vec::with_capacity(entries.len());
        for entry in entries {
            let address = entry["pubkey"]
                .as_str()
                .and_then(|a| Address::from_str(a).ok())
                .ok_or_else(|| malformed("program accounts"))?;
            value.push(
                snapshot(address, &entry["account"])
                    .ok_or_else(|| malformed("program accounts"))?,
            );
        }
        Ok(Read {
            value,
            context_slot: slot_of(&result, "program accounts")?,
        })
    }

    fn get_latest_blockhash(&self, commitment: Commitment) -> Result<LatestBlockhash, ReadError> {
        let result = self.read(
            "getLatestBlockhash",
            json!([{"commitment": commitment_name(commitment)}]),
        )?;
        let value = &result["value"];
        Ok(LatestBlockhash {
            blockhash: value["blockhash"]
                .as_str()
                .and_then(|h| Hash::from_str(h).ok())
                .ok_or_else(|| malformed("the latest blockhash"))?,
            last_valid_block_height: value["lastValidBlockHeight"]
                .as_u64()
                .ok_or_else(|| malformed("the latest blockhash"))?,
        })
    }

    fn get_finalized_block(&self) -> Result<FinalizedBlock, ReadError> {
        let result = self.read("getEpochInfo", json!([{"commitment": "finalized"}]))?;
        match (
            result["blockHeight"].as_u64(),
            result["absoluteSlot"].as_u64(),
        ) {
            (Some(block_height), Some(slot)) => Ok(FinalizedBlock { block_height, slot }),
            _ => Err(malformed("the finalized block")),
        }
    }

    fn send_transaction(
        &self,
        transaction: &Transaction,
        options: SendOptions,
    ) -> Result<(), SendError> {
        let mut config = json!({
            "encoding": "base64",
            "maxRetries": 0,
            "preflightCommitment": "confirmed",
            "skipPreflight": !options.simulate,
        });
        if let Some(slot) = options.min_context_slot {
            config["minContextSlot"] = json!(slot);
        }
        match self.call(
            "sendTransaction",
            json!([STANDARD.encode(wire(transaction)), config]),
        ) {
            Ok(_) => Ok(()),
            Err(CallError::Rpc {
                code: -32002,
                data: Some(data),
                message,
            }) => Err(match data.get("err").filter(|e| !e.is_null()) {
                Some(err) => SendError::SimulationFailed(failure_of(err)),
                None => SendError::Rejected(format!("{message} (code -32002)")),
            }),
            // The node answered and did not take the transaction.
            Err(CallError::Rpc { code, message, .. }) if (-32099..=-32000).contains(&code) => {
                Err(SendError::Rejected(format!("{message} (code {code})")))
            }
            Err(CallError::Rpc { code, message, .. }) => {
                Err(SendError::Unknown(format!("{message} (code {code})")))
            }
            Err(CallError::Http { status, .. }) => Err(SendError::Unknown(format!(
                "the node answered with HTTP status {status}"
            ))),
            Err(CallError::Transport(message)) => Err(SendError::Unknown(message)),
        }
    }

    fn get_signature_statuses(
        &self,
        signatures: &[Signature],
    ) -> Result<SignatureStatuses, ReadError> {
        let keys: Vec<String> = signatures.iter().map(ToString::to_string).collect();
        let result = self.read(
            "getSignatureStatuses",
            json!([keys, {"searchTransactionHistory": true}]),
        )?;
        let values = result["value"]
            .as_array()
            .ok_or_else(|| malformed("statuses"))?;
        let statuses = values
            .iter()
            .map(|status| {
                if status.is_null() {
                    return Ok(None);
                }
                let commitment = match status["confirmationStatus"].as_str() {
                    Some("finalized") => Commitment::Finalized,
                    Some("confirmed") => Commitment::Confirmed,
                    _ => Commitment::Processed,
                };
                Ok(Some(SignatureStatus {
                    slot: status["slot"]
                        .as_u64()
                        .ok_or_else(|| malformed("statuses"))?,
                    commitment,
                    error: Some(&status["err"])
                        .filter(|e| !e.is_null())
                        .map(failure_of),
                }))
            })
            .collect::<Result<Vec<_>, ReadError>>()?;
        if statuses.len() != signatures.len() {
            return Err(malformed("statuses"));
        }
        Ok(SignatureStatuses {
            context_slot: slot_of(&result, "statuses")?,
            statuses,
        })
    }

    fn get_recent_prioritization_fees(&self, accounts: &[Address]) -> Result<Vec<u64>, ReadError> {
        let keys: Vec<String> = accounts.iter().map(ToString::to_string).collect();
        let result = self.read("getRecentPrioritizationFees", json!([keys]))?;
        result
            .as_array()
            .ok_or_else(|| malformed("prioritization fees"))?
            .iter()
            .map(|fee| {
                fee["prioritizationFee"]
                    .as_u64()
                    .ok_or_else(|| malformed("prioritization fees"))
            })
            .collect()
    }
}
