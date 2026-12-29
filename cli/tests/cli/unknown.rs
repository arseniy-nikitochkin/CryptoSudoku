//! Exit code 3: a send that gets no answer and never shows a status (spec 7.2, 7.4).

use std::sync::atomic::Ordering;

use solana_address::Address;

use crate::e2e::run_e2e;
use crate::world::*;

/// Every signature the chain was offered is in the output.
#[track_caller]
pub(crate) fn assert_lists_every_signature(fx: &Fx, out: &Out) {
    assert_lists_since(fx, out, 0)
}

/// Every signature offered to the chain after the first `skip` distinct ones.
#[track_caller]
pub(crate) fn assert_lists_since(fx: &Fx, out: &Out, skip: usize) {
    let sigs: Vec<_> = fx
        .chain()
        .attempted_signatures()
        .into_iter()
        .skip(skip)
        .collect();
    assert!(!sigs.is_empty(), "something was sent");
    for s in sigs {
        assert!(
            out.all().contains(&s.to_string()),
            "{s} is listed\n{}",
            out.transcript()
        );
    }
}

pub(crate) fn heal(fx: &Fx) {
    fx.chain().clear_rule();
    fx.chain().statuses_down.store(false, Ordering::SeqCst);
}

fn hide_create(forward: bool) -> (Fx, Out) {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Sol);
    fx.chain().set_rule(move |tx| {
        if create_args(tx).is_some() {
            Action::Hide { forward }
        } else {
            Action::Pass
        }
    });
    let out = fx.create_with(&asset, 2, &[]);
    (fx, out)
}

#[test]
fn a_create_with_no_answer_exits_3_and_names_the_bounty_and_its_id() {
    for forward in [true, false] {
        let (fx, out) = hide_create(forward);
        out.code(3);
        assert_lists_every_signature(&fx, &out);
        let args = create_args(&fx.chain().sent_transactions()[0]).unwrap();
        let bounty = bounty_pda(&fx.creator.address, args.id);
        assert!(
            out.all().contains(&bounty.to_string()),
            "the bounty's address\n{}",
            out.transcript()
        );
        assert!(
            out.all().contains(&args.id.to_string()),
            "the id\n{}",
            out.transcript()
        );
        assert_eq!(
            fx.bounties().contains(&bounty),
            forward,
            "it landed only when forwarded"
        );
    }
}

#[test]
fn repeating_a_create_that_landed_with_its_id_funds_no_second_bounty() {
    let (fx, out) = hide_create(true);
    out.code(3);
    let args = create_args(&fx.chain().sent_transactions()[0]).unwrap();
    let bounty = bounty_pda(&fx.creator.address, args.id);
    assert_eq!(fx.bounties(), vec![bounty]);
    let balance = fx.balance(&fx.creator.address);
    let landed = fx.chain().landed().len();
    heal(&fx);

    let asset = fx.default_asset(Kind::Sol);
    let sends = fx.chain().sends();
    let again = fx.create_with(&asset, 2, &["--id", &args.id.to_string()]);
    again.failed();
    assert!(
        again.all().contains(&bounty.to_string()),
        "the existing bounty is named\n{}",
        again.transcript()
    );
    assert!(
        again.says("landed"),
        "it says that the earlier create landed\n{}",
        again.transcript()
    );
    assert_eq!(
        fx.chain().sends(),
        sends,
        "nothing is sent for a bounty that exists"
    );
    assert_eq!(fx.chain().landed().len(), landed);
    assert_eq!(
        fx.balance(&fx.creator.address),
        balance,
        "no second deposit"
    );
    assert_eq!(fx.bounties(), vec![bounty]);
}

#[test]
fn repeating_a_create_that_did_not_land_with_its_id_funds_exactly_one_bounty() {
    let (fx, out) = hide_create(false);
    out.code(3);
    let args = create_args(&fx.chain().sent_transactions()[0]).unwrap();
    assert!(fx.bounties().is_empty());
    heal(&fx);
    let asset = fx.default_asset(Kind::Sol);
    let again = fx.create_made(fx.create_with(&asset, 2, &["--id", &args.id.to_string()]));
    assert_eq!(again.id, args.id);
    assert_eq!(
        fx.bounties(),
        vec![bounty_pda(&fx.creator.address, args.id)]
    );
    // And once more: still one.
    fx.create_with(&asset, 2, &["--id", &args.id.to_string()])
        .failed();
    assert_eq!(fx.bounties().len(), 1);
}

#[test]
fn a_token_create_with_no_answer_names_the_bounty_and_its_id() {
    let fx = Fx::new();
    let asset = fx.default_asset(Kind::Spl);
    fx.chain().set_rule(|tx| {
        if create_args(tx).is_some() {
            Action::Hide { forward: true }
        } else {
            Action::Pass
        }
    });
    let out = fx.create_with(&asset, 2, &[]);
    out.code(3);
    assert_lists_every_signature(&fx, &out);
    let args = create_args(&fx.chain().sent_transactions()[0]).unwrap();
    assert!(out
        .all()
        .contains(&bounty_pda(&fx.creator.address, args.id).to_string()));
    assert!(out.all().contains(&args.id.to_string()));
}

/// Another action whose send gets no answer, on a bounty that is ready for it.
fn unknown_action(which: u8) {
    let fx = Fx::new();
    let made = fx.create(&fx.default_asset(Kind::Sol), 2);
    let (a, b) = (fx.solver("a"), fx.solver("b"));
    let file = fx.solution_file("s.txt", &solution_text());
    let hide = move |tx: &solana_transaction::Transaction| {
        let hit = match which {
            COMMIT => disc(tx) == Some(COMMIT),
            REVEAL => disc(tx) == Some(REVEAL),
            CLAIM_SOL => disc(tx) == Some(CLAIM_SOL),
            CLOSE_SOL => disc(tx) == Some(CLOSE_SOL),
            _ => disc(tx) == Some(CLOSE_SUBMISSION),
        };
        if hit {
            Action::Hide { forward: true }
        } else {
            Action::Pass
        }
    };
    let skip;
    let out = match which {
        COMMIT => {
            skip = fx.chain().attempted_signatures().len();
            fx.chain().set_rule(hide);
            fx.commit(&made.bounty, &a, &file, &[])
        }
        CLOSE_SUBMISSION => {
            fx.commit(&made.bounty, &a, &file, &[]).ok();
            fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
            skip = fx.chain().attempted_signatures().len();
            fx.chain().set_rule(hide);
            fx.simple("recover-rent", &made.bounty, &a, &[])
        }
        REVEAL => {
            fx.commit_both(&made.bounty, &a, &b);
            skip = fx.chain().attempted_signatures().len();
            fx.chain().set_rule(hide);
            fx.reveal(&made.bounty, &a, &[])
        }
        CLAIM_SOL => {
            fx.commit_both(&made.bounty, &a, &b);
            fx.reveal(&made.bounty, &a, &["--no-claim"]).ok();
            skip = fx.chain().attempted_signatures().len();
            fx.chain().set_rule(hide);
            fx.simple("claim", &made.bounty, &a, &[])
        }
        _ => {
            fx.set_unix(reveal_deadline_of(&fx.bounty_data(&made.bounty)));
            skip = fx.chain().attempted_signatures().len();
            fx.chain().set_rule(hide);
            fx.simple("close", &made.bounty, &fx.creator, &[])
        }
    };
    out.code(3);
    assert_lists_since(&fx, &out, skip);
}

#[test]
fn a_commit_with_no_answer_exits_3() {
    unknown_action(COMMIT)
}
#[test]
fn a_reveal_with_no_answer_exits_3() {
    unknown_action(REVEAL)
}
#[test]
fn a_claim_with_no_answer_exits_3() {
    unknown_action(CLAIM_SOL)
}
#[test]
fn a_close_with_no_answer_exits_3() {
    unknown_action(CLOSE_SOL)
}
#[test]
fn a_recover_rent_with_no_answer_exits_3() {
    unknown_action(CLOSE_SUBMISSION)
}

#[test]
fn e2e_with_no_answer_to_its_create_exits_3_and_names_what_it_needs() {
    let fx = Fx::new();
    fx.chain().set_rule(|tx| {
        if create_args(tx).is_some() {
            Action::Hide { forward: true }
        } else {
            Action::Pass
        }
    });
    let dir = fx.tmp.join("run");
    let out = run_e2e(&fx, Kind::Sol, &dir, &[]);
    out.code(3);
    assert_lists_every_signature(&fx, &out);
    assert!(
        out.all().contains(&path_str(&dir)),
        "the directory\n{}",
        out.transcript()
    );
    let args = create_args(
        &fx.chain()
            .sent_transactions()
            .iter()
            .find(|t| create_args(t).is_some())
            .unwrap()
            .clone(),
    )
    .unwrap();
    let bounty: Address = bounty_pda(&fx.creator.address, args.id);
    assert!(
        out.all().contains(&bounty.to_string()),
        "the bounty\n{}",
        out.transcript()
    );
    assert!(
        out.all().contains(&args.id.to_string()),
        "its id\n{}",
        out.transcript()
    );
}

#[test]
fn a_failed_read_alone_is_not_an_unknown_outcome() {
    // Nothing was sent: the node was never reachable. That is a failure (1), not an unknown (3).
    let fx = Fx::new();
    fx.chain().reads_down.store(true, Ordering::SeqCst);
    let out = fx.create_with(&fx.default_asset(Kind::Sol), 1, &[]);
    out.failed();
    assert_eq!(fx.chain().sends(), 0);
}
