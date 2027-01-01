//! Prints proof size, security and proving time for a range of parameters.
use p3_air::BaseAir;
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_field::PrimeCharacteristicRing;
use p3_uni_stark::{
    prove, verify, AirLayout, ConjecturedSecurity, OpeningShape, ProvenSecurity,
    StarkSecurityParams,
};
use stark_4x4::config::{config, Challenge, Params};
use stark_4x4::{public_inputs, trace, SudokuAir, Val, GIVENS, SOLUTION};
use std::time::Instant;

fn main() {
    println!("rows blowup queries pow arity final | proof bytes | proven conjectured | prove ms verify ms");
    for (log_blowup, pow) in [(2, 16), (3, 16), (4, 16), (5, 16), (6, 16)] {
        for log_arity in [1, 3] {
            for target in [80, 100] {
                // The fewest queries that reach the target, proven or conjectured.
                for proven in [false, true] {
                    let found = (4..200).find_map(|queries| {
                        let need = 2 * (queries + 4);
                        let log_rows = (need as f64).log2().ceil() as usize;
                        let p = Params {
                            log_rows,
                            log_blowup,
                            queries,
                            query_pow: pow,
                            log_arity,
                            log_final: 0,
                        };
                        let (a, b) = security(p);
                        ((if proven { a } else { b }) >= target).then_some(p)
                    });
                    let Some(p) = found else {
                        println!("blowup {} arity {log_arity} target {target} proven {proven}: not reached", 1 << log_blowup);
                        continue;
                    };
                    run(p, target, proven);
                }
            }
        }
    }
}

fn security(p: Params) -> (usize, usize) {
    let fri = p3_fri::FriParameters {
        log_blowup: p.log_blowup,
        log_final_poly_len: p.log_final,
        max_log_arity: p.log_arity,
        num_queries: p.queries,
        batch_proof_of_work_bits: 0,
        commit_proof_of_work_bits: 0,
        query_proof_of_work_bits: p.query_pow,
        mmcs: (),
    };
    let params = StarkSecurityParams::from_air::<Val, Challenge, _>(
        fri.security_regime(),
        &SudokuAir,
        AirLayout::from_air::<Val>(&SudokuAir),
        TwoAdicMultiplicativeCoset::new(Val::ONE, p.log_rows).unwrap(),
        123,
        128,
        1,
        OpeningShape::hiding(4),
        fri.grinding_sites(),
    );
    (
        ProvenSecurity::compute_from_proof(p.log_rows + 1, &params).security_bits(),
        ConjecturedSecurity::compute_from_params(&params, p.log_rows + 1).security_bits,
    )
}

fn run(p: Params, target: usize, by_proven: bool) {
    let config = config(p, [7; 32]);
    let public = public_inputs(&[9; 32], &GIVENS);
    assert_eq!(public.len(), BaseAir::<Val>::num_public_values(&SudokuAir));
    let start = Instant::now();
    let proof = prove(&config, &SudokuAir, trace(&SOLUTION, p.log_rows), &public)
        .unwrap_or_else(|e| panic!("{p:?}: {e:?}"));
    let prove_ms = start.elapsed().as_secs_f64() * 1e3;
    let bytes = postcard::to_allocvec(&proof).unwrap();
    let start = Instant::now();
    verify(&config, &SudokuAir, &proof, &public).unwrap_or_else(|e| panic!("{p:?}: {e:?}"));
    let verify_ms = start.elapsed().as_secs_f64() * 1e3;
    let other = public_inputs(&[8; 32], &GIVENS);
    assert!(verify(&config, &SudokuAir, &proof, &other).is_err());
    let (a, b) = security(p);
    println!(
        "{:4} {:6} {:7} {:3} {:5} {:5} | {:11} | {a:6} {b:11} | {prove_ms:8.1} {verify_ms:9.1}  target {target} {}",
        1 << p.log_rows, 1 << p.log_blowup, p.queries, p.query_pow, p.log_arity, p.log_final, bytes.len(),
        if by_proven { "proven" } else { "conjectured" },
    );
}
