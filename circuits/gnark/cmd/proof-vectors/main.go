// Command proof-vectors prints proofs of the second scheme (15.14) for the
// program's tests: for each board size a proof of the fixtures' statement for a
// fixed wallet, a proof for the same wallet and a puzzle that differs in one
// cell, and, on the 4x4 board, a proof for a second wallet. The statements are
// those of program/tests/common/mod.rs: the solution is the shifted-rows grid
// and every third cell of it, from the first, is left empty in the givens. The
// proofs are made by the prover with the committed proving keys, with fresh
// randomness, so the output differs on every run; the committed file is one run:
//
//	go run ./cmd/proof-vectors > ../vectors/proofs-scheme-2.json
//
// Run it from circuits/gnark.
package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"

	"github.com/consensys/gnark/logger"

	"sudoku-bounty/circuits/gnark/prover"
)

// The public keys of the ed25519 keys with the seeds 0x51 and 0x52 repeated 32
// times, which the program's tests use as the solvers' keypairs.
const (
	walletA = "c050c5637a44fa8629fff3cccce2300cb362a63d99d95fc54145266f4332445a"
	walletB = "2012cb90ca60e8e5d8daf66e2272d2233e0486d557e8c66141ed8920177d7eb7"
)

type vector struct {
	Kind    string `json:"kind"`
	BoxSide int    `json:"box_side"`
	Wallet  string `json:"wallet"`
	Givens  []int  `json:"givens"`
	Soln    []int  `json:"solution"`
	Proof   string `json:"proof"`
}

func main() {
	logger.Disable() // gnark logs to standard output
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	var out struct {
		Note    string   `json:"note"`
		Scheme  int      `json:"scheme"`
		Vectors []vector `json:"vectors"`
	}
	out.Scheme = 2
	out.Note = "Proofs of the second scheme (Groth16 over BLS12-381, gnark) made by circuits/gnark/cmd/proof-vectors with the committed proving keys and fresh randomness, once. kind: valid is the fixtures' statement for the wallet; other_givens is the same wallet and solution with the given at cell 1 emptied; valid_b is the fixtures' statement for the second wallet. givens and solution have one integer per cell, row by row; wallet is 64 hex digits and proof 384 (192 bytes). The wallets are the public keys of the ed25519 seeds 0x51 and 0x52 repeated 32 times."
	for _, box := range []int{2, 3, 4} {
		n := box * box
		size := fmt.Sprintf("%[1]dx%[1]d", n)
		key, err := os.ReadFile("keys/" + size + ".pk")
		if err != nil {
			return err
		}
		system, err := os.ReadFile("keys/" + size + ".r1cs")
		if err != nil {
			return err
		}
		p, err := prover.New(key, system)
		if err != nil {
			return err
		}
		solution := make([]byte, n*n)
		givens := make([]byte, n*n)
		for r := 0; r < n; r++ {
			for c := 0; c < n; c++ {
				i := r*n + c
				solution[i] = byte((box*(r%box)+r/box+c)%n + 1)
				if i%3 != 0 {
					givens[i] = solution[i]
				}
			}
		}
		other := append([]byte(nil), givens...)
		other[1] = 0
		cases := []struct {
			kind, wallet string
			givens       []byte
		}{{"valid", walletA, givens}, {"other_givens", walletA, other}}
		if box == 2 {
			cases = append(cases, struct {
				kind, wallet string
				givens       []byte
			}{"valid_b", walletB, givens})
		}
		for _, c := range cases {
			wallet, err := hex.DecodeString(c.wallet)
			if err != nil {
				return err
			}
			proof, err := p.Prove(c.givens, solution, wallet)
			if err != nil {
				return err
			}
			out.Vectors = append(out.Vectors, vector{c.kind, box, c.wallet, ints(c.givens), ints(solution), hex.EncodeToString(proof)})
		}
	}
	text, err := json.MarshalIndent(out, "", " ")
	if err != nil {
		return err
	}
	fmt.Println(string(text))
	return nil
}

func ints(b []byte) []int {
	out := make([]int, len(b))
	for i, v := range b {
		out[i] = int(v)
	}
	return out
}
