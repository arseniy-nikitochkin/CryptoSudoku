//! Balances before and after an action, and what changed, by name.

use std::collections::BTreeMap;

use solana_address::Address;

use super::chain::*;
use super::mints::amount_of;

#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    /// Lamports and token amount of each tracked address.
    pub balances: BTreeMap<Address, (u64, u64)>,
}

/// A change of one address: lamports and token units.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Delta {
    pub sol: i128,
    pub tok: i128,
}

pub fn sol(n: i128) -> Delta {
    Delta { sol: n, tok: 0 }
}

pub fn tok(n: i128) -> Delta {
    Delta { sol: 0, tok: n }
}

pub fn both(s: i128, t: i128) -> Delta {
    Delta { sol: s, tok: t }
}

impl World {
    /// The lamports and token amounts of `addresses` now. A token amount is read where the account
    /// belongs to a token program and is long enough to be a token account.
    pub fn snapshot(&self, addresses: &[Address]) -> Snapshot {
        let mut balances = BTreeMap::new();
        for a in addresses {
            let (lamports, amount) = match self.account(a) {
                None => (0, 0),
                Some(acc) => {
                    let is_token = (acc.owner == token_program()
                        || acc.owner == token_2022_program())
                        && acc.data.len() >= 165;
                    (acc.lamports, if is_token { amount_of(&acc) } else { 0 })
                }
            };
            balances.insert(*a, (lamports, amount));
        }
        Snapshot { balances }
    }

    /// Asserts that, between `before` and now, each address in `expected` changed by exactly its
    /// delta and every other address in `before` did not change.
    #[track_caller]
    pub fn assert_changes(&self, what: &str, before: &Snapshot, expected: &[(Address, Delta)]) {
        let addresses: Vec<Address> = before.balances.keys().copied().collect();
        let after = self.snapshot(&addresses);
        let mut wrong = Vec::new();
        for (address, (l0, t0)) in &before.balances {
            let (l1, t1) = after.balances[address];
            let want = expected.iter().filter(|(a, _)| a == address).fold(
                Delta { sol: 0, tok: 0 },
                |acc, (_, d)| Delta {
                    sol: acc.sol + d.sol,
                    tok: acc.tok + d.tok,
                },
            );
            let got = Delta {
                sol: i128::from(l1) - i128::from(*l0),
                tok: i128::from(t1) - i128::from(*t0),
            };
            if got != want {
                wrong.push(format!(
                    "  {}: lamports {:+} (expected {:+}), tokens {:+} (expected {:+})",
                    self.name(address),
                    got.sol,
                    want.sol,
                    got.tok,
                    want.tok
                ));
            }
        }
        for (a, _) in expected {
            assert!(
                before.balances.contains_key(a),
                "{what}: {} is expected to change but is not tracked",
                self.name(a)
            );
        }
        assert!(
            wrong.is_empty(),
            "{what}: balances differ\n{}",
            wrong.join("\n")
        );
    }
}
