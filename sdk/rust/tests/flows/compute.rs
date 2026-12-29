//! The compute limit of every action: enough to land, and not wasteful, on every board size with a
//! full winners list, for each kind of token, also with a low bump and lamports sent to the
//! addresses beforehand. And the size of the transactions.

use solana_address::Address;
use solana_keypair::Keypair;
use solana_signer::Signer;
use sudoku_bounty_sdk::*;

use crate::scene::*;
use crate::world::*;

const MAX_TX_SIZE: usize = 1_232;
/// What the SDK may add to the measured cost: the 10% and the search of each derived address,
/// stated generously. Beyond it, the limit is wasteful.
fn waste_allowed(consumed: u64) -> u64 {
    consumed / 2 + 5_000
}

/// The transaction behind `landed`: it ran within its limit, not far below it, and fits the wire.
#[track_caller]
pub(crate) fn check_limit(w: &World, landed: &Landed, what: &str) -> TxInfoLite {
    let sent = w.recording().sent();
    let tx = sent
        .iter()
        .rfind(|s| s.tx.signatures.first() == Some(&landed.signature))
        .unwrap_or_else(|| panic!("{what}: no recorded transaction for the signature"));
    // Spec 7.2: the limit is the measured cost plus 10%, so the first transaction signed is the
    // one that lands. A call that ran out of compute and signed again with twice the limit has
    // more than one signature, and its first send ran out in the simulation.
    assert_eq!(
        landed.signatures.len(),
        1,
        "{what}: the first limit was not enough, the call signed again: {:?}",
        landed.signatures
    );
    let attempts = sent
        .iter()
        .filter(|s| landed.signatures.contains(&s.tx.signatures[0]))
        .count();
    assert_eq!(
        attempts, 1,
        "{what}: the transaction was sent {attempts} times"
    );
    let limit = u64::from(
        tx.info
            .limit
            .unwrap_or_else(|| panic!("{what}: no compute limit set")),
    );
    let consumed = tx
        .consumed
        .unwrap_or_else(|| panic!("{what}: no simulation"));
    assert!(
        consumed <= limit,
        "{what}: the limit {limit} is below the {consumed} units used"
    );
    // One limit serves every case of an instruction, set for the worst (spec 7.2 "Fees"), so a
    // close that finds nothing to do is checked for being enough only; `worst_close` below
    // checks its limit against the case that uses the most.
    if !what.starts_with("close") {
        assert!(
            limit <= consumed + waste_allowed(consumed),
            "{what}: the limit {limit} is wasteful for {consumed} units used"
        );
    }
    // Spec 7.2: the limit is the cost plus 10%. The allowance for the address searches is rounded,
    // so 9% is the floor that is checked.
    assert!(
        limit * 100 >= consumed * 109,
        "{what}: the limit {limit} is below the {consumed} units used plus 9% ({})",
        consumed * 109 / 100
    );
    assert!(
        tx.info.size <= MAX_TX_SIZE,
        "{what}: the transaction takes {} bytes, above {MAX_TX_SIZE}",
        tx.info.size
    );
    TxInfoLite {
        limit,
        consumed,
        size: tx.info.size,
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct TxInfoLite {
    pub limit: u64,
    pub consumed: u64,
    pub size: usize,
}

/// An id whose Bounty (and, for a token, whose vault) has a low bump, so that the searches the
/// program and the associated token program make take many tries.
fn low_bump_id(s: &Scene) -> u64 {
    for id in 1u64.. {
        let (bounty, bump) = bounty_pda(&s.creator.address, id);
        if bump > 249 {
            continue;
        }
        if let (Some(program), Some(mint)) = (s.program(), s.mint) {
            if ata_with_bump(&bounty, &program, &mint).1 > 249 {
                continue;
            }
        }
        return id;
    }
    unreachable!()
}

fn low_bump_solver(s: &Scene, bounty: &Address, name: &str) -> Solver {
    loop {
        let keypair = Keypair::new();
        let address = keypair.pubkey();
        if submission_pda(bounty, &address).1 > 249 {
            continue;
        }
        if let (Some(program), Some(mint)) = (s.program(), s.mint) {
            if ata_with_bump(&address, &program, &mint).1 > 249 {
                continue;
            }
        }
        let p = s.w.party_from(keypair, name, 10 * SOL);
        let client = s.w.client(&p);
        return Solver { p, client };
    }
}

fn measure(asset: Asset, box_side: u8, hard: bool) {
    let s = Scene::new(asset);
    let w = &s.w;
    let creator = s.creator.address;
    let id = if hard { low_bump_id(&s) } else { 1 };
    let bounty = bounty_pda(&creator, id).0;
    s.label_bounty(&bounty);
    let prefund = |address: &Address| {
        if hard {
            w.put_lamports(address, 1_000_000);
        }
    };
    prefund(&bounty);
    if asset.is_token() {
        prefund(&s.vault(&bounty));
    }

    let created = s
        .client
        .create_bounty(CreateBounty {
            board: puzzle(box_side),
            prize: s.prize(),
            winners: 32,
            schedule: schedule(),
            id: Some(id),
        })
        .unwrap_or_else(|e| panic!("create: {e:?}"));
    check_limit(w, &created.transaction, "create_bounty");

    // M commits first, with the sequence number 0, then 32 others take 1 to 32, and one more, 33.
    let m = if hard {
        low_bump_solver(&s, &bounty, "m")
    } else {
        s.solver("m")
    };
    prefund(&submission_pda(&bounty, &m.address()).0);
    if asset.is_token() {
        prefund(&s.ata_of(&m.address()));
    }
    let right = solution(box_side);
    let r = m.client.commit(&bounty, &right).unwrap();
    assert_eq!(r.seq, Some(0));
    check_limit(w, r.transaction.as_ref().unwrap(), "commit");
    let others: Vec<Party> = (1..=32)
        .map(|i| w.party(&format!("o{i}"), 10 * SOL))
        .collect();
    for o in &others {
        w.raw_commit(o, &bounty, &right);
    }
    let late = s.solver("late");
    late.client.commit(&bounty, &right).unwrap();
    assert_eq!(w.bounty_view(&bounty).commit_count, 34);

    // Reveals in descending order fill the winners list, so that M's is the one that finds it full.
    w.warp_to(OPENS);
    for o in others.iter().rev() {
        w.raw_reveal(o, &bounty, &right);
    }
    assert_eq!(
        w.bounty_view(&bounty).winners,
        (1..=32).collect::<Vec<u32>>()
    );
    let r = m.client.reveal(&bounty).unwrap();
    assert!(r.claimed, "seq 0 is paid at once: {r:?}");
    check_limit(w, r.transaction.as_ref().unwrap(), "reveal with claim");
    assert_eq!(
        w.bounty_view(&bounty).winners,
        (0..=31).collect::<Vec<u32>>()
    );

    // A claim for another solver, with the list full.
    let r = m
        .client
        .claim_with(
            Claim {
                bounty,
                solver: Some(others[0].address),
            },
            &ActionOptions::default(),
        )
        .unwrap();
    check_limit(w, &r.transaction, "claim");

    // A Submission that cannot win.
    let r = late.client.recover_rent(&bounty).unwrap();
    check_limit(w, &r.transaction, "recover_rent");

    // After the deadline: a close that leaves the accounts open, the remaining claims, the close.
    w.warp_to(RD);
    let r = s.client.close_bounty(&bounty).unwrap();
    assert!(!r.closed);
    check_limit(w, &r.transaction, "close that leaves the accounts open");
    for o in &others[1..31] {
        let r = m
            .client
            .claim_with(
                Claim {
                    bounty,
                    solver: Some(o.address),
                },
                &ActionOptions::default(),
            )
            .unwrap();
        check_limit(w, &r.transaction, "claim after the deadline");
    }
    let r = s.client.close_bounty(&bounty).unwrap();
    assert!(r.closed);
    check_limit(w, &r.transaction, "close");
}

macro_rules! measured {
    ($($name:ident: $asset:expr, $side:expr;)*) => {$(
        mod $name {
            use super::*;
            #[test]
            fn normal() {
                measure($asset, $side, false)
            }
            #[test]
            fn low_bump_and_funded_addresses() {
                measure($asset, $side, true)
            }
        }
    )*};
}

measured! {
    sol_4x4: Asset::Sol, 2;
    sol_9x9: Asset::Sol, 3;
    sol_16x16: Asset::Sol, 4;
    spl_4x4: Asset::Spl, 2;
    spl_9x9: Asset::Spl, 3;
    spl_16x16: Asset::Spl, 4;
    token_2022_4x4: Asset::Token2022, 2;
    token_2022_9x9: Asset::Token2022, 3;
    token_2022_16x16: Asset::Token2022, 4;
    token_2022_extensions_4x4: Asset::Token2022Extensions, 2;
    token_2022_extensions_9x9: Asset::Token2022Extensions, 3;
    token_2022_extensions_16x16: Asset::Token2022Extensions, 4;
}

// ---------------------------------------------------------------------------------------------
// The largest transactions, with a separate fee payer too (spec 5.8)
// ---------------------------------------------------------------------------------------------

fn largest(asset: Asset, separate_payer: bool) {
    let s = Scene::new(asset);
    let w = &s.w;
    let payer = w.party("payer", 10 * SOL);
    let wallet_client = |p: &Party| w.client_with(Some(p), separate_payer.then_some(&payer), None);
    let creator_client = wallet_client(&s.creator);
    let created = creator_client
        .create_bounty(CreateBounty {
            board: puzzle(4),
            ..s.input(32, 1)
        })
        .unwrap();
    let tx = check_limit(w, &created.transaction, "create of a 16x16 bounty");
    println!(
        "{} create 16x16 payer={separate_payer}: {} bytes, limit {}, used {}",
        asset.name(),
        tx.size,
        tx.limit,
        tx.consumed
    );
    let a = s.w.party("a", 10 * SOL);
    let a_client = wallet_client(&a);
    a_client.commit(&created.bounty, &solution(4)).unwrap();
    w.warp_to(OPENS);
    let r = a_client.reveal(&created.bounty).unwrap();
    assert!(r.claimed);
    let tx = check_limit(
        w,
        r.transaction.as_ref().unwrap(),
        "reveal with claim on a 16x16 board",
    );
    println!(
        "{} reveal+claim 16x16 payer={separate_payer}: {} bytes, limit {}, used {}",
        asset.name(),
        tx.size,
        tx.limit,
        tx.consumed
    );
}

macro_rules! largest_tests {
    ($($name:ident: $asset:expr;)*) => {$(
        mod $name {
            use super::*;
            #[test]
            fn one_signer() {
                largest($asset, false)
            }
            #[test]
            fn with_a_separate_fee_payer() {
                largest($asset, true)
            }
        }
    )*};
}

largest_tests! {
    largest_sol: Asset::Sol;
    largest_spl: Asset::Spl;
    largest_token_2022: Asset::Token2022;
    largest_token_2022_extensions: Asset::Token2022Extensions;
}

/// The close that uses the most: it refunds, makes the creator's token account and closes both
/// accounts. Its limit is the one every close is sent with.
fn worst_close(asset: Asset) {
    let s = Scene::new(asset);
    let w = &s.w;
    let created = s.create(32, 1);
    if asset.is_token() {
        w.put(
            &s.ata_of(&s.creator.address),
            solana_account::Account {
                lamports: 0,
                data: vec![],
                owner: system_program(),
                executable: false,
                rent_epoch: 0,
            },
        );
    }
    w.warp_to(RD);
    let r = s.client.close_bounty(&created.bounty).unwrap();
    assert!(r.closed, "{r:?}");
    assert_eq!(r.refunded, asset.prize() * 32);
    check_limit(w, &r.transaction, "the close that refunds and closes");
}

macro_rules! worst_close_tests {
    ($($name:ident: $asset:expr;)*) => {$(
        #[test]
        fn $name() {
            worst_close($asset)
        }
    )*};
}

worst_close_tests! {
    worst_close_sol: Asset::Sol;
    worst_close_spl: Asset::Spl;
    worst_close_token_2022: Asset::Token2022;
    worst_close_token_2022_extensions: Asset::Token2022Extensions;
}
