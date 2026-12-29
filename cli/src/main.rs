//! The binary: the real network, clock and environment, and the call of `run`.

use std::ffi::OsString;
use std::io::Read;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use sudoku_bounty_cli::{endpoint_host, run, Host, Streams};
use sudoku_bounty_sdk::{RealScheduler, RpcTransport, Scheduler, Transport};

/// The most time the genesis hash may take, from connecting to the last byte.
const GENESIS_TIME: Duration = Duration::from_secs(20);
/// The answer to `getGenesisHash` is a few dozen bytes.
const GENESIS_ANSWER_LIMIT: u64 = 4_096;

struct RealHost;

impl Host for RealHost {
    fn transport(&self, endpoint: &str) -> Arc<dyn Transport> {
        Arc::new(RpcTransport::new(endpoint))
    }

    fn scheduler(&self) -> Arc<dyn Scheduler> {
        Arc::new(RealScheduler)
    }

    fn genesis_hash(&self, endpoint: &str) -> Result<String, String> {
        let host = endpoint_host(endpoint);
        // Errors of the HTTP client can name the address: they are not shown, only what kind of
        // failure it was.
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(GENESIS_TIME))
            .max_redirects(0)
            .build();
        let agent = ureq::Agent::new_with_config(config);
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"getGenesisHash"}"#;
        let mut response = agent
            .post(endpoint)
            .header("content-type", "application/json")
            .send(body)
            .map_err(|error| match error {
                ureq::Error::Timeout(_) => format!("{host} did not answer in time"),
                _ => format!("the request to {host} failed"),
            })?;
        if !response.status().is_success() {
            return Err(format!(
                "{host} answered with status {}",
                response.status().as_u16()
            ));
        }
        let mut text = String::new();
        response
            .body_mut()
            .as_reader()
            .take(GENESIS_ANSWER_LIMIT)
            .read_to_string(&mut text)
            .map_err(|_| format!("the answer of {host} could not be read"))?;
        let answer: serde_json::Value =
            serde_json::from_str(&text).map_err(|_| format!("the answer of {host} is not JSON"))?;
        answer
            .get("result")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| format!("{host} did not answer with a genesis hash"))
    }

    fn home_dir(&self) -> Option<PathBuf> {
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
        if home.is_empty() {
            None
        } else {
            Some(PathBuf::from(home))
        }
    }

    fn rpc_url(&self) -> Option<String> {
        std::env::var("SUDOKU_BOUNTY_RPC_URL").ok()
    }
}

fn main() -> ExitCode {
    // A panic message can carry a value that is not to be shown: say only that one happened.
    std::panic::set_hook(Box::new(|_| {
        eprintln!("error: internal error; this is a bug in sudoku-bounty");
    }));
    let args: Vec<OsString> = std::env::args_os().collect();
    let mut input = std::io::stdin();
    let mut output = std::io::stdout();
    let mut errors = std::io::stderr();
    let code = run(
        args,
        &RealHost,
        Streams {
            input: &mut input,
            output: &mut output,
            errors: &mut errors,
        },
    );
    ExitCode::from(code)
}
