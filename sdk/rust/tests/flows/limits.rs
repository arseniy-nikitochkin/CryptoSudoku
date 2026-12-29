//! The compute limit where it is tightest: the largest board, a full winners list, every action
//! that creates an account, and addresses that cost the program the most to derive. One limit
//! serves every case of an instruction, so each case must stay within it (a limit that is too low
//! makes an action fail for good). Every case prints its units used, the limit and the margin
//! (run with `--nocapture`; the lines start with `LIMIT`).

use solana_account::Account;
use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;
use sudoku_bounty_sdk::*;

use crate::compute::check_limit;
use crate::scene::*;
use crate::world::*;

/// A derived address counts as worst when its bump is this low or lower: the program and the
/// associated token program try every bump from 255 down, so a low one costs the most. A bump of
/// 249 or lower for both a Submission and an associated account takes a few thousand wallets to
/// find, which is worse than the best of a few hundred.
const LOW: u8 = 249;
const PREFUND: u64 = 1_000_000;

fn token_ok(s: &Scene, owner: &Address) -> bool {
    match (s.program(), s.mint) {
        (Some(program), Some(mint)) => ata_with_bump(owner, &program, &mint).1 <= LOW,
        _ => true,
    }
}

/// A scene whose creator has a low bump for the associated account when `hard`.
fn scene(asset: Asset, hard: bool) -> Scene {
    let w = World::new();
    let mint = asset.mint_spec().map(|spec| w.add_mint(&spec));
    let mut probe = Scene {
        w,
        asset,
        mint,
        creator: Party {
            name: String::new(),
            keypair: Keypair::new(),
            address: Address::default(),
        },
        client: placeholder_client(),
    };
    let keypair = loop {
        let k = Keypair::new();
        if !hard || token_ok(&probe, &k.pubkey()) {
            break k;
        }
    };
    let creator = probe.w.party_from(keypair, "creator", 100 * SOL);
    if let (Some(program), Some(mint)) = (probe.program(), probe.mint) {
        let a = probe
            .w
            .fund_ata(&program, &mint, &creator.address, CREATOR_TOKENS);
        probe.w.label(&a, "creator_ata");
    }
    probe.client = probe.w.client(&creator);
    probe.creator = creator;
    probe
}

fn placeholder_client() -> SudokuBountyClient {
    SudokuBountyClient::builder()
        .rpc_url("http://127.0.0.1:9")
        .build()
        .expect("a client that is replaced before it is used")
}

fn prefund(s: &Scene, hard: bool, address: &Address) {
    if hard {
        s.w.put_lamports(address, PREFUND);
    }
}

/// An id whose Bounty and vault have low bumps when `hard`.
fn pick_id(s: &Scene, hard: bool) -> u64 {
    for id in 1u64.. {
        if !hard {
            return id;
        }
        let (bounty, bump) = bounty_pda(&s.creator.address, id);
        if bump <= LOW && token_ok(s, &bounty) {
            return id;
        }
    }
    unreachable!()
}

/// A solver whose Submission and associated account have low bumps when `hard`.
fn solver_for(s: &Scene, bounty: &Address, name: &str, hard: bool) -> Solver {
    let keypair = loop {
        let k = Keypair::new();
        let a = k.pubkey();
        if !hard || (submission_pda(bounty, &a).1 <= LOW && token_ok(s, &a)) {
            break k;
        }
    };
    let p = s.w.party_from(keypair, name, 10 * SOL);
    let client = s.w.client(&p);
    Solver { p, client }
}

fn prefund_solver(s: &Scene, hard: bool, bounty: &Address, solver: &Address) {
    prefund(s, hard, &submission_pda(bounty, solver).0);
    if s.asset.is_token() {
        prefund(s, hard, &s.ata_of(solver));
    }
}

struct Report {
    tag: String,
    failures: std::cell::RefCell<Vec<String>>,
}

impl Report {
    fn new(tag: String) -> Self {
        Self {
            tag,
            failures: Default::default(),
        }
    }

    /// Checks one case and goes on, so that one case that breaks a rule does not hide the
    /// cases after it; `finish` fails the test with all of them.
    fn check(&self, w: &World, landed: &Landed, what: &str) {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            check_limit(w, landed, what)
        }));
        match result {
            Ok(t) => println!(
                "LIMIT {} | {what}: used {} limit {} margin {} size {}",
                self.tag,
                t.consumed,
                t.limit,
                t.limit - t.consumed,
                t.size
            ),
            Err(panic) => {
                let message = panic
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| panic.downcast_ref::<&str>().map(|s| (*s).to_string()))
                    .unwrap_or_default();
                println!("LIMIT {} | FAILED {message}", self.tag);
                self.failures.borrow_mut().push(message);
            }
        }
    }

    fn finish(self) {
        let failures = self.failures.into_inner();
        assert!(
            failures.is_empty(),
            "{} cases break the limit rules ({}):\n{}",
            failures.len(),
            self.tag,
            failures.join("\n")
        );
    }
}

/// The whole life of a bounty on the largest board with 32 winners, with the winners list full.
fn full_list(asset: Asset, hard: bool) {
    let s = scene(asset, hard);
    let w = &s.w;
    let rep = Report::new(format!("{} hard={hard}", asset.name()));
    let id = pick_id(&s, hard);
    let bounty = bounty_pda(&s.creator.address, id).0;
    s.label_bounty(&bounty);
    prefund(&s, hard, &bounty);
    if asset.is_token() {
        prefund(&s, hard, &s.vault(&bounty));
    }
    let input = CreateBounty {
        board: puzzle(4),
        ..s.input(32, id)
    };
    let created = s
        .client
        .create_bounty(input.clone())
        .unwrap_or_else(|e| panic!("create: {e:?}"));
    assert_eq!(created.bounty, bounty);
    rep.check(w, &created.transaction, "create_bounty 16x16");

    let right = solution(4);
    // M is first (seq 0). Then 32 others take 1 to 32: Z (31) is the last winner of the final
    // list, D (32) is the one that M's reveal pushes out. Then three that never reveal.
    let m = solver_for(&s, &bounty, "m", hard);
    prefund_solver(&s, hard, &bounty, &m.address());
    let r = m.client.commit(&bounty, &right).unwrap();
    assert_eq!(r.seq, Some(0));
    rep.check(w, r.transaction.as_ref().unwrap(), "commit");

    let mut others: Vec<Party> = Vec::new();
    let mut z = None;
    let mut d = None;
    for i in 1..=32u32 {
        let p = if i == 31 || i == 32 {
            let sv = solver_for(&s, &bounty, &format!("o{i}"), hard);
            let p = Party {
                name: sv.p.name.clone(),
                keypair: sv.p.keypair.insecure_clone(),
                address: sv.p.address,
            };
            if i == 31 {
                z = Some(sv);
            } else {
                d = Some(sv);
            }
            p
        } else {
            w.party(&format!("o{i}"), 10 * SOL)
        };
        prefund_solver(&s, hard, &bounty, &p.address);
        w.raw_commit(&p, &bounty, &right);
        others.push(p);
    }
    let (z, d) = (z.unwrap(), d.unwrap());
    let mut never = Vec::new();
    for name in ["late", "y", "n"] {
        let sv = solver_for(&s, &bounty, name, hard);
        prefund_solver(&s, hard, &bounty, &sv.address());
        w.raw_commit(&sv.p, &bounty, &right);
        never.push(sv);
    }
    let [late, y, n]: [Solver; 3] = never.try_into().ok().unwrap();
    assert_eq!(w.bounty_view(&bounty).commit_count, 36);

    w.warp_to(OPENS);
    for o in others.iter().rev() {
        w.raw_reveal(o, &bounty, &right);
    }
    assert_eq!(
        w.bounty_view(&bounty).winners,
        (1..=32).collect::<Vec<u32>>()
    );
    // The winner is placed first in a full list and the last one leaves it; its account is made.
    let r = m.client.reveal(&bounty).unwrap();
    assert!(r.claimed, "{r:?}");
    rep.check(
        w,
        r.transaction.as_ref().unwrap(),
        "reveal with a claim that creates the token account, list full",
    );
    assert_eq!(
        w.bounty_view(&bounty).winners,
        (0..=31).collect::<Vec<u32>>()
    );
    if asset.is_token() {
        assert_eq!(w.token_balance(&s.ata_of(&m.address())), asset.prize());
    }

    // The last winner of the list, paid on its own, its token account made by the claim.
    let r = z.client.claim(&bounty).unwrap();
    rep.check(
        w,
        &r.transaction,
        "claim of the last winner, creating the token account",
    );
    if asset.is_token() {
        assert_eq!(w.token_balance(&s.ata_of(&z.address())), asset.prize());
    }

    // Revealed and no longer a winner.
    let r = d.client.recover_rent(&bounty).unwrap();
    rep.check(w, &r.transaction, "recover_rent, revealed and pushed out");

    // Committed and never revealed, after the deadline.
    w.warp_to(RD);
    let r = n.client.recover_rent(&bounty).unwrap();
    rep.check(w, &r.transaction, "recover_rent, never revealed");

    let r = s.client.close_bounty(&bounty).unwrap();
    assert!(!r.closed);
    rep.check(w, &r.transaction, "close that leaves the accounts open");
    for o in &others[0..30] {
        let r = s
            .client
            .claim_with(
                Claim {
                    bounty,
                    solver: Some(o.address),
                },
                &ActionOptions::default(),
            )
            .unwrap();
        rep.check(
            w,
            &r.transaction,
            "claim after the deadline, creating the token account",
        );
    }
    let r = s.client.close_bounty(&bounty).unwrap();
    assert!(r.closed);
    rep.check(w, &r.transaction, "close of a paid bounty");
    assert!(!w.exists(&bounty));

    // The bounty is gone.
    let r = late.client.recover_rent(&bounty).unwrap();
    rep.check(w, &r.transaction, "recover_rent, bounty gone");

    // The bounty is made again at its address; Y's Submission belongs to the earlier one.
    prefund(&s, hard, &bounty);
    if asset.is_token() {
        prefund(&s, hard, &s.vault(&bounty));
    }
    let again = s.client.create_bounty(input).unwrap();
    assert_eq!(again.bounty, bounty);
    rep.check(
        w,
        &again.transaction,
        "create_bounty again at the same address",
    );
    let r = y.client.recover_rent(&bounty).unwrap();
    rep.check(w, &r.transaction, "recover_rent, bounty re-created");
    rep.finish();
}

/// A close that makes the creator's token account while a separate fee payer pays.
fn close_with_fee_payer(asset: Asset, hard: bool) {
    let s = scene(asset, hard);
    let w = &s.w;
    let rep = Report::new(format!("{} hard={hard} fee payer", asset.name()));
    let payer = w.party("payer", 10 * SOL);
    let client = w.client_with(Some(&s.creator), Some(&payer), None);
    let id = pick_id(&s, hard);
    let bounty = bounty_pda(&s.creator.address, id).0;
    prefund(&s, hard, &bounty);
    if asset.is_token() {
        prefund(&s, hard, &s.vault(&bounty));
    }
    let created = client
        .create_bounty(CreateBounty {
            board: puzzle(4),
            ..s.input(32, id)
        })
        .unwrap();
    rep.check(w, &created.transaction, "create_bounty 16x16");
    if asset.is_token() {
        let account = s.ata_of(&s.creator.address);
        w.put(
            &account,
            Account {
                lamports: if hard { PREFUND } else { 0 },
                data: vec![],
                owner: system_program(),
                executable: false,
                rent_epoch: 0,
            },
        );
    }
    w.warp_to(RD);
    let r = client.close_bounty(&bounty).unwrap();
    assert!(r.closed, "{r:?}");
    assert_eq!(r.refunded, asset.prize() * 32);
    rep.check(
        w,
        &r.transaction,
        "the close that refunds, makes the creator's account and closes",
    );
    if asset.is_token() {
        assert_eq!(
            w.token_balance(&s.ata_of(&s.creator.address)),
            asset.prize() * 32
        );
    }
    rep.finish();
}

macro_rules! limits {
    ($($name:ident: $asset:expr;)*) => {$(
        mod $name {
            use super::*;
            #[test]
            fn full_list_normal() {
                full_list($asset, false)
            }
            #[test]
            fn full_list_worst_bumps_and_funded_addresses() {
                full_list($asset, true)
            }
            #[test]
            fn close_with_fee_payer_normal() {
                close_with_fee_payer($asset, false)
            }
            #[test]
            fn close_with_fee_payer_worst_bumps_and_funded_addresses() {
                close_with_fee_payer($asset, true)
            }
        }
    )*};
}

limits! {
    sol: Asset::Sol;
    spl: Asset::Spl;
    token_2022: Asset::Token2022;
    token_2022_extensions: Asset::Token2022Extensions;
}
