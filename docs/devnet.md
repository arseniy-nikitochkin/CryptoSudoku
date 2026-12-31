# Devnet

What runs on devnet and the transactions that prove it, for milestone M8 (`docs/plan.md`, section 3.1). Every transaction below was read back from devnet, those of phase 1 on 2026-12-29 and those of 2026-12-31 on that day or the next: each is finalized without an error.

## Program

| | |
| --- | --- |
| Program id | `Eby5azNebEU1Cpx5vuDmHf54T81soAH5yQL3MMRod18a` |
| Deploy transaction of the current code, an upgrade | [`5h85MKAdizXvgdY65Tcy9UhExNnjfUVj45wNWcBzzQreGDXd8HDUwcmrBRpHjpSHaAPv6iQjZceipi2J1XV7Cadf`](https://explorer.solana.com/tx/5h85MKAdizXvgdY65Tcy9UhExNnjfUVj45wNWcBzzQreGDXd8HDUwcmrBRpHjpSHaAPv6iQjZceipi2J1XV7Cadf?cluster=devnet), slot 539160247, 2026-12-31 |
| Built from | the program source of commit `123d97b`, with the feature `devnet-test-keys` and the toolchain of spec 4.2 |
| SHA-256 of `target/deploy-devnet/sudoku_bounty.so` | `5e63255bf03c3ac5cd412c818126696cacff7896f9d716454800fa23a83ad6d8` |

The code on devnet is the same, byte for byte, as a local build of that source. It holds the test keys of a one-party setup (spec 15.6) and the PLONK verifier (15.16). The upgrade before it, built from commit `8151cfd` (SHA-256 `c199dc38...0db6d0a7`), was [`3PLtzY4bwmcS2J59U7hij5ztWoZkcp24gryACtXfmVgMrSoZwMpf6xeAUfPyk4KVRCxg1agGNSvyehzhR8Jt4myc`](https://explorer.solana.com/tx/3PLtzY4bwmcS2J59U7hij5ztWoZkcp24gryACtXfmVgMrSoZwMpf6xeAUfPyk4KVRCxg1agGNSvyehzhR8Jt4myc?cluster=devnet) in slot 539110786. The commit-reveal runs below were made on the code before that upgrade, built from commit `6d1113e` (SHA-256 `0971ced5...74555073`).

## IDL

`idl/sudoku_bounty.codama.json` is published with the Program Metadata program, in the account `7gb81ok6xu8myo5PPn4AMg4zcGwG2hvCYE4hTPfkEHFi`. Read back from devnet, it has the same bytes as the file. It was published again for proof mode on 2026-12-31, in slot 539115540 ([`JJSTa2fbpWi2TU5WKWZxXTxXpeNuiK3vs4BxCA7UPWZ1kdpQUYfWXTuHAMrYJADeNh4ftbDvUqvdCNGMcwoFur8`](https://explorer.solana.com/tx/JJSTa2fbpWi2TU5WKWZxXTxXpeNuiK3vs4BxCA7UPWZ1kdpQUYfWXTuHAMrYJADeNh4ftbDvUqvdCNGMcwoFur8?cluster=devnet)). When the program's interface changes, it is published again.

| Slot | Transaction |
| --- | --- |
| 538437988 | [`3ee7SagpfxVcSgwkf16oArrDcY5KYhWUnJSsprGcNKU8rWwHrarrVGfSKGzn84EAgjTbSyh9JvRBaaSNG4s388wV`](https://explorer.solana.com/tx/3ee7SagpfxVcSgwkf16oArrDcY5KYhWUnJSsprGcNKU8rWwHrarrVGfSKGzn84EAgjTbSyh9JvRBaaSNG4s388wV?cluster=devnet) |
| 538437993 | [`5GYxtjVU7JnhNRAEs2oko3vruLqbnM87WATLquetULTS6efLDZCRP3yo4Y7HrLf8B5dksWLm5FcDGofLjVET8Y4e`](https://explorer.solana.com/tx/5GYxtjVU7JnhNRAEs2oko3vruLqbnM87WATLquetULTS6efLDZCRP3yo4Y7HrLf8B5dksWLm5FcDGofLjVET8Y4e?cluster=devnet) |
| 538437993 | [`3Z5jHm2XAbXehUYVK4YQMg99F1aDSu7sXaYWTAuziFAf7Y3PbjfzMzbayA6MtT79uCfoW6KqRXFYzwjmc9MhNTt7`](https://explorer.solana.com/tx/3Z5jHm2XAbXehUYVK4YQMg99F1aDSu7sXaYWTAuziFAf7Y3PbjfzMzbayA6MtT79uCfoW6KqRXFYzwjmc9MhNTt7?cluster=devnet) |
| 538437994 | [`4q3F3f7RtouQbcbL57rdPcYoXe6C6KmtrUNA1fm9HTR1zL8iooeEbxamo5RaiM8TJon3rBHir99DSWqSpRDrXTRp`](https://explorer.solana.com/tx/4q3F3f7RtouQbcbL57rdPcYoXe6C6KmtrUNA1fm9HTR1zL8iooeEbxamo5RaiM8TJon3rBHir99DSWqSpRDrXTRp?cluster=devnet) |
| 538437999 | [`RGjtbQtLkuD2wp2AUfQa6XsrA6YLVNmxCg7qf8vQEGzbRtvSVr3pKo5nMjiahqn2GrvisoyjpurHrEtBRsg5DmB`](https://explorer.solana.com/tx/RGjtbQtLkuD2wp2AUfQa6XsrA6YLVNmxCg7qf8vQEGzbRtvSVr3pKo5nMjiahqn2GrvisoyjpurHrEtBRsg5DmB?cluster=devnet) |

## `e2e` runs

`sudoku-bounty e2e` (spec 7.4) was run once for each kind of asset on 2026-12-29, with the CLI built from commit `eab5a66`. In each run a bounty with two winner places is created, two solvers commit, reveal and are paid, and the bounty is closed. Afterwards the bounty and both solver wallets no longer exist on the chain.

| Asset | Bounty | Prize per solver | Net cost to the creator |
| --- | --- | --- | --- |
| SOL | `3zKf6ubGBLJkPkTn9yu9KwMsfovjQM5sf7gf3e1opcMZ` | 0.001 SOL | 0.000050037 SOL |
| SPL Token | `Gnb5tkqhnnLq9FnYoeoYuMXDCVxu6XdgNJvKBrcRCGbP` | 1 token (1,000,000 base units) | 0.002864273 SOL |
| Token-2022 | `GQYkjNwhoPU5RU7YJDPQYgbzDHQxkzm2sMmqDU6Pcq7Q` | 1 token (1,000,000 base units) | 0.002902938 SOL |

The last column is the creator's net cost. The creator funds the solver wallets, which pay the fees of their own commits and reveals, and gets back the SOL left in them, SOL prizes included. In the token runs the net cost also holds the rent of the test mint and of the token accounts of the creator and both solvers, which stay on the chain.

### SOL

| Step | Slot | Transaction |
| --- | --- | --- |
| Fund the solver wallets | 538455186 | [`54kYeQgmztdKCnCgFxwHHVCoTZfW4LbXdwe4ebxBxa7xt3voxFjeHocNAGx8g9nqKZobDCUfHZsnkbrw6feyfJTh`](https://explorer.solana.com/tx/54kYeQgmztdKCnCgFxwHHVCoTZfW4LbXdwe4ebxBxa7xt3voxFjeHocNAGx8g9nqKZobDCUfHZsnkbrw6feyfJTh?cluster=devnet) |
| Create the bounty | 538455195 | [`3PY7FZWB35QCFR3qN7JRL2WNDvhX279ybeVtkmfLFii3wWqQY2MozuiEf2xqCgZxYd8S4SW4q8kkiXtrz8PsTTKZ`](https://explorer.solana.com/tx/3PY7FZWB35QCFR3qN7JRL2WNDvhX279ybeVtkmfLFii3wWqQY2MozuiEf2xqCgZxYd8S4SW4q8kkiXtrz8PsTTKZ?cluster=devnet) |
| Commit (solver-b) | 538455205 | [`3y3xyRfmb1y1gos8G4PCHyTJra18jhoNVAV6fH3KvKHCMT3WCDGqq1BsvYXpVt6JySfQ9MpcKrGooJWQ6mrHVu1s`](https://explorer.solana.com/tx/3y3xyRfmb1y1gos8G4PCHyTJra18jhoNVAV6fH3KvKHCMT3WCDGqq1BsvYXpVt6JySfQ9MpcKrGooJWQ6mrHVu1s?cluster=devnet) |
| Commit (solver-a) | 538455206 | [`4HmnFYQnJejrhRsfw1nE4ZHqdKS8qSMLDhoQcji2inpqJ6zcHEmsdjc3B6sSUdpd3RW2DG3Q8SohXAjXnR2h6MkF`](https://explorer.solana.com/tx/4HmnFYQnJejrhRsfw1nE4ZHqdKS8qSMLDhoQcji2inpqJ6zcHEmsdjc3B6sSUdpd3RW2DG3Q8SohXAjXnR2h6MkF?cluster=devnet) |
| Reveal and claim (solver-b) | 538455822 | [`ZRMMuBxZfj1HGo2G79BHD4sip5Q6b3wLPJ5nfxtysUfPvXWEjbHC3gQ1D4sWqA4wpgjuako3mAxrAJhekzLjfzc`](https://explorer.solana.com/tx/ZRMMuBxZfj1HGo2G79BHD4sip5Q6b3wLPJ5nfxtysUfPvXWEjbHC3gQ1D4sWqA4wpgjuako3mAxrAJhekzLjfzc?cluster=devnet) |
| Reveal and claim (solver-a) | 538455823 | [`4xYYkMyiJAemawj8EztUPHZbGM3cWmHFRbW1LQu1pJGvbiLNjkFcJx8kaTWmNN8rqpYFtRwhg2YxthDJzcNZqQXa`](https://explorer.solana.com/tx/4xYYkMyiJAemawj8EztUPHZbGM3cWmHFRbW1LQu1pJGvbiLNjkFcJx8kaTWmNN8rqpYFtRwhg2YxthDJzcNZqQXa?cluster=devnet) |
| Close the bounty | 538455832 | [`5v8jmkewy6NJLtHb6318qm7cjeGTCxwNCEnni4GoHc1FazBzCaRrpNRBi6RftomafpLzvE77Wtiq2abnKVXoAwnt`](https://explorer.solana.com/tx/5v8jmkewy6NJLtHb6318qm7cjeGTCxwNCEnni4GoHc1FazBzCaRrpNRBi6RftomafpLzvE77Wtiq2abnKVXoAwnt?cluster=devnet) |
| Return the solvers' SOL to the creator | 538455840 | [`3GYaSDB4Ub9RgEBf1a5o5cECRTKyArMLKychsdkon1CQTgp8HZWbET18NAkwm9xWLEAHWZy15QPDzo2BMhZiD7tt`](https://explorer.solana.com/tx/3GYaSDB4Ub9RgEBf1a5o5cECRTKyArMLKychsdkon1CQTgp8HZWbET18NAkwm9xWLEAHWZy15QPDzo2BMhZiD7tt?cluster=devnet) |

### SPL Token

| Step | Slot | Transaction |
| --- | --- | --- |
| Fund the solver wallets | 538456011 | [`LnhBRb8GvfzELs2meWcqTQJfDEVJD5VgAhKQUavARHDWuFEtWpZ2qRNiVqZGr6rJJJcm1EambrB2f8pEswnYYw2`](https://explorer.solana.com/tx/LnhBRb8GvfzELs2meWcqTQJfDEVJD5VgAhKQUavARHDWuFEtWpZ2qRNiVqZGr6rJJJcm1EambrB2f8pEswnYYw2?cluster=devnet) |
| Create the test mint and its tokens | 538456019 | [`5N1tVHz8PdBJczQeQbDtiUaeoL1HJ2fChHScK9YQtJDaurvHps1FGryqscMC5AF9LZiqYZC9H7LUHFfZvj2dC5Dn`](https://explorer.solana.com/tx/5N1tVHz8PdBJczQeQbDtiUaeoL1HJ2fChHScK9YQtJDaurvHps1FGryqscMC5AF9LZiqYZC9H7LUHFfZvj2dC5Dn?cluster=devnet) |
| Create the bounty | 538456028 | [`5tTVd5QEV6bvLngBXsEiF3dBw9NkiTN6KbyhLAU2FV1KyP6bySyNf7dY6t36EBbX15RmEbXf7n8Zzf55gwocqbfr`](https://explorer.solana.com/tx/5tTVd5QEV6bvLngBXsEiF3dBw9NkiTN6KbyhLAU2FV1KyP6bySyNf7dY6t36EBbX15RmEbXf7n8Zzf55gwocqbfr?cluster=devnet) |
| Commit (solver-a) | 538456039 | [`4GttxttZ5L9CP8ipTHtxxFPtwhnTWN4M9hA8soskX4Fn2F5QFS2JzvWbTxW2fCT5xm7tqX2Ja6uj1LmooYcCvQ6J`](https://explorer.solana.com/tx/4GttxttZ5L9CP8ipTHtxxFPtwhnTWN4M9hA8soskX4Fn2F5QFS2JzvWbTxW2fCT5xm7tqX2Ja6uj1LmooYcCvQ6J?cluster=devnet) |
| Commit (solver-b) | 538456038 | [`Anb17Q2AZufG72zGQM4aQi7y51YE3sD2smmCDdKXTrxVPvuRpHKTMShAtc8J3AKePUcSEfbZiJRyCSA2HoSTkU5`](https://explorer.solana.com/tx/Anb17Q2AZufG72zGQM4aQi7y51YE3sD2smmCDdKXTrxVPvuRpHKTMShAtc8J3AKePUcSEfbZiJRyCSA2HoSTkU5?cluster=devnet) |
| Reveal and claim (solver-b) | 538456657 | [`y5nZiRakcgUzgjLDYmYpZmTkFUtPZtssQ75mjZU9ReDeWWkEUqW9jygFSttfEjDLEYVxu6todRhUkh1gmU6Svup`](https://explorer.solana.com/tx/y5nZiRakcgUzgjLDYmYpZmTkFUtPZtssQ75mjZU9ReDeWWkEUqW9jygFSttfEjDLEYVxu6todRhUkh1gmU6Svup?cluster=devnet) |
| Reveal and claim (solver-a) | 538456657 | [`4jYVeXT1zhEj7hmcMyX7gQotizmFUJEaGMghBcgSGNVadHMqLWaDmxVV84eUyrd1pdVZj5dp4mYW8nJXcM4z5WQq`](https://explorer.solana.com/tx/4jYVeXT1zhEj7hmcMyX7gQotizmFUJEaGMghBcgSGNVadHMqLWaDmxVV84eUyrd1pdVZj5dp4mYW8nJXcM4z5WQq?cluster=devnet) |
| Close the bounty | 538456667 | [`4jcV9q6a9GNb8qx9pGDbpNAAmNo7hGQFJcPLZGidHKgzEdAJJjyHMpgssWMcqRvpbu1ZcgVebEsKwjvUaAZUGHgc`](https://explorer.solana.com/tx/4jcV9q6a9GNb8qx9pGDbpNAAmNo7hGQFJcPLZGidHKgzEdAJJjyHMpgssWMcqRvpbu1ZcgVebEsKwjvUaAZUGHgc?cluster=devnet) |
| Return the solvers' SOL to the creator | 538456677 | [`3haGD34QmAVRgz25JWxp15CMu2nGLMu5D762CAEEwwvb6gFerb5w9dGoXnqNetLVZfTJsToSYZreg6WYDAfzVZey`](https://explorer.solana.com/tx/3haGD34QmAVRgz25JWxp15CMu2nGLMu5D762CAEEwwvb6gFerb5w9dGoXnqNetLVZfTJsToSYZreg6WYDAfzVZey?cluster=devnet) |

### Token-2022

| Step | Slot | Transaction |
| --- | --- | --- |
| Fund the solver wallets | 538457130 | [`47zqjg2GK1yuX52staLugjLJ4TdXi6yCjDaKegSmjBaymWye1V54gfSr27zwv6J85PMMTgZ5HMtYnBPM2dzduGVK`](https://explorer.solana.com/tx/47zqjg2GK1yuX52staLugjLJ4TdXi6yCjDaKegSmjBaymWye1V54gfSr27zwv6J85PMMTgZ5HMtYnBPM2dzduGVK?cluster=devnet) |
| Create the test mint and its tokens | 538457137 | [`rDP8sbazC4gAiVXoRMSis1mB8pcjfUMzgj3Zi8afmxBrF3uHFq4WgG7VGRi7boxsGBzFTdSTdCw6WaRL8AkQMPE`](https://explorer.solana.com/tx/rDP8sbazC4gAiVXoRMSis1mB8pcjfUMzgj3Zi8afmxBrF3uHFq4WgG7VGRi7boxsGBzFTdSTdCw6WaRL8AkQMPE?cluster=devnet) |
| Create the bounty | 538457147 | [`4u1dKCpAodz43K8AcLf54WvtXeazEAFYo8aQzQDZrK86kLVYfRnoVbwUvAQUUGDuk8ySMZX6YdUht19kU9XZW7Qt`](https://explorer.solana.com/tx/4u1dKCpAodz43K8AcLf54WvtXeazEAFYo8aQzQDZrK86kLVYfRnoVbwUvAQUUGDuk8ySMZX6YdUht19kU9XZW7Qt?cluster=devnet) |
| Commit (solver-a) | 538457157 | [`66weEqMCFrxV2GaJwEjpQBjSmPRafBNwGgJQfoP7cVkGBEk7rKWCfQmjjxjM7EzMaWkcmsgRXuWrvpA28PY3nC9f`](https://explorer.solana.com/tx/66weEqMCFrxV2GaJwEjpQBjSmPRafBNwGgJQfoP7cVkGBEk7rKWCfQmjjxjM7EzMaWkcmsgRXuWrvpA28PY3nC9f?cluster=devnet) |
| Commit (solver-b) | 538457158 | [`4dm7czX9JdXPTNChJyzE81CdRFLnqx45Gm7YBKJP6DA7gayDtMJj9EVh8Vk8XtfrEQLwEueMZjJ55bKnFvpjcjBX`](https://explorer.solana.com/tx/4dm7czX9JdXPTNChJyzE81CdRFLnqx45Gm7YBKJP6DA7gayDtMJj9EVh8Vk8XtfrEQLwEueMZjJ55bKnFvpjcjBX?cluster=devnet) |
| Reveal and claim (solver-a) | 538457776 | [`5iFdVbSGMRqxdKSzvdEwyRQ1s84fAsZYRLxBv4fcxVVqxoi67xP6KWkJQSNMwghVDnJaB1UU2Laq4WhY4T61b937`](https://explorer.solana.com/tx/5iFdVbSGMRqxdKSzvdEwyRQ1s84fAsZYRLxBv4fcxVVqxoi67xP6KWkJQSNMwghVDnJaB1UU2Laq4WhY4T61b937?cluster=devnet) |
| Reveal and claim (solver-b) | 538457776 | [`2CsoZH6XkrxeaFt3M4te2MveVsNCXmM4qvdqSaT4v2SFiW8vD5BsAJMwTvMd1Pw1hrA6UzL47Y6eDgVKgBNomnps`](https://explorer.solana.com/tx/2CsoZH6XkrxeaFt3M4te2MveVsNCXmM4qvdqSaT4v2SFiW8vD5BsAJMwTvMd1Pw1hrA6UzL47Y6eDgVKgBNomnps?cluster=devnet) |
| Close the bounty | 538457786 | [`5etpuN6jo3BZZxcbdAZgSX9sYSRMTmcxsTpUeBvUsiMEPDSUR11DgRpZBGZxeqkhJa8dv1oH5PR1BQcRDkgJrfpo`](https://explorer.solana.com/tx/5etpuN6jo3BZZxcbdAZgSX9sYSRMTmcxsTpUeBvUsiMEPDSUR11DgRpZBGZxeqkhJa8dv1oH5PR1BQcRDkgJrfpo?cluster=devnet) |
| Return the solvers' SOL to the creator | 538457837 | [`3ueyL4g1e6LwtTjX6XZL7vwPn24eq36Xm2gEgPwQYiWoFPYew1VLTxNfp62gQdVbrhEgLU4xCJ8EkaN8pwYtnwyn`](https://explorer.solana.com/tx/3ueyL4g1e6LwtTjX6XZL7vwPn24eq36Xm2gEgPwQYiWoFPYew1VLTxNfp62gQdVbrhEgLU4xCJ8EkaN8pwYtnwyn?cluster=devnet) |

## Proof mode

`sudoku-bounty e2e --asset sol --scheme 1` (spec 7.4) was run on 2026-12-31 on the upgrade before the current code, for milestones M13 and M14: Groth16 with arkworks on a 4x4 board, two winner places of 0.001 SOL. The bounty is `FQqMqjNhiBwmuGDKezDVK1B2zbFg2y7UURoHQ4AZSbL6`. Each proof was verified and its solver paid 0.001 SOL in the same transaction. The bounty and both winner records were closed.

| Step | Slot | Transaction | Compute units of the program |
| --- | --- | --- | ---: |
| Create the bounty | 539115991 | [`5pgsACV9AmwVY469UADEuDaGNsWpTD53wXKimJEVqdhjQ7Qz7NJX6CkMvK7oFwSiCQ9pmojnnLzrvvbiPqvFcP7V`](https://explorer.solana.com/tx/5pgsACV9AmwVY469UADEuDaGNsWpTD53wXKimJEVqdhjQ7Qz7NJX6CkMvK7oFwSiCQ9pmojnnLzrvvbiPqvFcP7V?cluster=devnet) | 5,129 |
| Proof and prize, solver `FAaoMxsjsyoLRaVepVaXbbEXjwgFibRAE7vQg7TkjRY2` | 539116000 | [`5gjp7QMX9bLbBUekT2g7dvWnov73tbVZ6ZpkhxqgkYeoqNPDePvfQhg2mbEju53YZqye65NuhknrkGbhjAfy36CD`](https://explorer.solana.com/tx/5gjp7QMX9bLbBUekT2g7dvWnov73tbVZ6ZpkhxqgkYeoqNPDePvfQhg2mbEju53YZqye65NuhknrkGbhjAfy36CD?cluster=devnet) | 90,169 |
| Proof and prize, solver `3ZJvCKV5Znc6ffCneVSBD3BNJvkxyWVCaCZZg1R85PUF` | 539116000 | [`54Te5ELeNRkgBrFx1ndeYndmHXpBYVtATHw4bYLzoiXrzzVhL2JXeTLUiyra8uF13maDkDXbQXfeUodFdm5Tr963`](https://explorer.solana.com/tx/54Te5ELeNRkgBrFx1ndeYndmHXpBYVtATHw4bYLzoiXrzzVhL2JXeTLUiyra8uF13maDkDXbQXfeUodFdm5Tr963?cluster=devnet) | 90,881 |
| Close the bounty | 539116008 | [`4Y8ECguc2C4qJQxZEpYPAAoKwPKNoW93sMEGusJBXKrH16vVMaFGP8BmVeZpR9pP3s7jykQWSxCXaj7gx8ytjqBA`](https://explorer.solana.com/tx/4Y8ECguc2C4qJQxZEpYPAAoKwPKNoW93sMEGusJBXKrH16vVMaFGP8BmVeZpR9pP3s7jykQWSxCXaj7gx8ytjqBA?cluster=devnet) | 671 |
| Recover the rent of the first winner record | 539116016 | [`24vo3WcCym3cUPz7gxPH4E2vpHQomEJXXbMYr7oVKaAGJvsHTbw6V2sxFsqW67rpinDa7UK3A8yUDcntx7Q4uoDo`](https://explorer.solana.com/tx/24vo3WcCym3cUPz7gxPH4E2vpHQomEJXXbMYr7oVKaAGJvsHTbw6V2sxFsqW67rpinDa7UK3A8yUDcntx7Q4uoDo?cluster=devnet) | 431 |
| Recover the rent of the second winner record | 539116057 | [`3nUedjVVzSC9PGQgmN2RY2yQvrJvCeLvKWD3MXiPbfC8T8XKLCYqs6cq6aTFbmyFvbKozR1ML8RmMXh4RzQ5suzb`](https://explorer.solana.com/tx/3nUedjVVzSC9PGQgmN2RY2yQvrJvCeLvKWD3MXiPbfC8T8XKLCYqs6cq6aTFbmyFvbKozR1ML8RmMXh4RzQ5suzb?cluster=devnet) | 431 |

The first proof used exactly the units measured in the test runtime (`docs/compute.md`), the second 712 more, two more candidates of the address search.

### PLONK, from the app

On 2026-12-31 (UTC) a 4x4 bounty for scheme 4 (PLONK with gnark, milestone M16) was created and solved in the web app, on the current code. The proof was made in the browser. The program verified it and paid the solver 0.5 SOL in the same transaction. The bounty is `8S2RC3AxAxj1xc3VuU5EqBP5jhFk2udPX3F5dKEiLYCk`; the wallet that created it also solved it.

| Step | Slot | Transaction | Compute units of the program |
| --- | --- | --- | ---: |
| Create the bounty | 539265202 | [`2ZDY8NL2hYGXaam9GrvcgdFMqtNT6kSQ2vQb9ZGwXrqFULHD2Lx74Fj6VN1z44M2qYYzPfgaN3geyUcPpayN85nd`](https://explorer.solana.com/tx/2ZDY8NL2hYGXaam9GrvcgdFMqtNT6kSQ2vQb9ZGwXrqFULHD2Lx74Fj6VN1z44M2qYYzPfgaN3geyUcPpayN85nd?cluster=devnet) | 9,083 |
| Proof and prize, solver `G3118HCekJsSMPHtUkDgkkbem6e3vnztZX4MPMdgk8x5` | 539265342 | [`34g7hAAZwsmDghsEG5gg9ZqXAu15a7eTVNgjZJAjB4RVKZQvyRoB3G8y7o7FwyPnFKdGW9N7euGNLennC6mmuFbx`](https://explorer.solana.com/tx/34g7hAAZwsmDghsEG5gg9ZqXAu15a7eTVNgjZJAjB4RVKZQvyRoB3G8y7o7FwyPnFKdGW9N7euGNLennC6mmuFbx?cluster=devnet) | 380,994 |

The proof's transaction is 951 bytes, as measured in `docs/compute.md`.

Not run on devnet: schemes 2 and 3, boards of 9x9 and 16x16, and token prizes in proof mode.
