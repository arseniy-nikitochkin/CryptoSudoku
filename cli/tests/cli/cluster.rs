//! The endpoint: `--url`, the environment, the default; the Solana CLI's configuration is never
//! read (spec 7.4, "Cluster").

use crate::world::*;

fn endpoints_of(fx: &Fx, args: &[&str]) -> Vec<String> {
    lock(&fx.host.endpoints).clear();
    lock(&fx.host.genesis_asked).clear();
    let out = fx.run(args);
    out.ok();
    let mut seen = fx.host.endpoints();
    seen.extend(lock(&fx.host.genesis_asked).clone());
    assert!(
        !seen.is_empty(),
        "the command reached an endpoint\n{}",
        out.transcript()
    );
    seen
}

#[test]
fn the_default_cluster_is_devnet() {
    let fx = Fx::new();
    for e in endpoints_of(&fx, &["list"]) {
        assert_eq!(e.trim_end_matches('/'), "https://api.devnet.solana.com");
    }
}

#[test]
fn url_devnet_is_devnet_and_url_localhost_is_this_computer() {
    let fx = Fx::new();
    for e in endpoints_of(&fx, &["list", "--url", "devnet"]) {
        assert_eq!(e.trim_end_matches('/'), "https://api.devnet.solana.com");
    }
    for e in endpoints_of(&fx, &["list", "--url", "localhost"]) {
        assert_eq!(e.trim_end_matches('/'), "http://127.0.0.1:8899");
    }
}

#[test]
fn an_endpoint_as_an_address_is_used_as_it_is() {
    let fx = Fx::new();
    for e in endpoints_of(&fx, &["list", "--url", "http://rpc.example.test:8899"]) {
        assert!(e.contains("rpc.example.test:8899"), "{e}");
    }
}

#[test]
fn the_environment_is_used_when_there_is_no_url() {
    let fx = Fx::new();
    *lock(&fx.host.env_url) = Some("http://env.example.test:8899".into());
    for e in endpoints_of(&fx, &["list"]) {
        assert!(e.contains("env.example.test"), "{e}");
    }
}

#[test]
fn the_url_beats_the_environment() {
    let fx = Fx::new();
    *lock(&fx.host.env_url) = Some("http://env.example.test:8899".into());
    for e in endpoints_of(&fx, &["list", "--url", "http://flag.example.test:8899"]) {
        assert!(
            e.contains("flag.example.test") && !e.contains("env.example.test"),
            "{e}"
        );
    }
    for e in endpoints_of(&fx, &["list", "--url", "devnet"]) {
        assert!(
            e.contains("devnet") && !e.contains("env.example.test"),
            "{e}"
        );
    }
    for e in endpoints_of(&fx, &["list", "--url", "localhost"]) {
        assert!(!e.contains("env.example.test"), "{e}");
    }
}

#[test]
fn the_environment_beats_the_default() {
    let fx = Fx::new();
    *lock(&fx.host.env_url) = Some("http://env.example.test:8899".into());
    for e in endpoints_of(&fx, &["list"]) {
        assert!(!e.contains("devnet"), "{e}");
    }
}

#[test]
fn the_url_may_come_after_the_subcommand_s_arguments() {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 1);
    let b = made.bounty.to_string();
    for e in endpoints_of(&fx, &["status", &b, "--url", "http://flag.example.test"]) {
        assert!(e.contains("flag.example.test"), "{e}");
    }
}

#[test]
fn the_solana_cli_configuration_is_never_read() {
    let fx = Fx::new();
    let home = lock(&fx.host.home).clone().unwrap();
    let cfg = home.join(".config/solana/cli");
    std::fs::create_dir_all(&cfg).unwrap();
    std::fs::write(
        cfg.join("config.yml"),
        "json_rpc_url: https://api.mainnet-beta.solana.com\nkeypair_path: /nonexistent/id.json\n",
    )
    .unwrap();
    for e in endpoints_of(&fx, &["list"]) {
        assert!(!e.contains("mainnet"), "{e}");
        assert!(e.contains("devnet"), "{e}");
    }
    fx.create_with(&fx.default_asset(Kind::Sol), 1, &[]).ok();
}

#[test]
fn an_endpoint_that_names_mainnet_is_refused_only_by_its_hash() {
    // The name proves nothing; the genesis hash decides.
    let fx = Fx::new();
    let k = fx.creator.file();
    let board = board_text();
    let create = |url: &str| {
        fx.run(&[
            "create",
            "--url",
            url,
            "--keypair",
            &k,
            "--board",
            &board,
            "--prize",
            "0.005",
            "--winners",
            "1",
            "--commit-for",
            "30m",
            "--reveal-for",
            "2h",
        ])
    };
    create("https://api.mainnet-beta.solana.com").ok();
    fx.host.set_genesis(Ok(MAINNET_HASH.into()));
    let sends = fx.chain().sends();
    create("https://rpc.example.test").failed();
    assert_eq!(fx.chain().sends(), sends);
}
