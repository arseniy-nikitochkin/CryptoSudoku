// Command plonk-vectors prints proofs of the fourth scheme (15.16) for the
// program's tests, with what gnark's own verifier does with them: for each
// board size a proof of the fixtures' statement for a fixed wallet, a proof for
// the same wallet and a puzzle that differs in one cell, and a proof for a
// second wallet; and for the first of each board size, fifteen
// damaged copies, one per element of the proof. The statements are those of
// proof-vectors (15.14). The proofs are made with the committed proving keys and
// fresh randomness, so the output differs on every run; the committed file is
// one run:
//
//	go run ./cmd/plonk-vectors > ../vectors/proofs-scheme-4.json
//
// Every proof, valid or damaged, goes through gnark's verifier with a spy in
// place of each of its two hashes, which records what the verifier hashed and
// what came out: gamma, beta, alpha and zeta from the first, and the value that
// folds the openings at zeta from the second. The program's tests compare these
// with their own reading of the hash lists of 15.16. Run it from circuits/gnark.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"os"
	"slices"

	"github.com/consensys/gnark-crypto/ecc"
	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark/backend"
	plonk "github.com/consensys/gnark/backend/plonk/bls12-381"
	"github.com/consensys/gnark/backend/witness"
	cs "github.com/consensys/gnark/constraint/bls12-381"
	"github.com/consensys/gnark/logger"

	plonkprover "sudoku-bounty/circuits/gnark/plonk"
	"sudoku-bounty/circuits/gnark/prover"
)

// The public keys of the ed25519 keys with the seeds 0x51 and 0x52 repeated 32
// times, which the program's tests use as the solvers' keypairs.
const (
	walletA = "c050c5637a44fa8629fff3cccce2300cb362a63d99d95fc54145266f4332445a"
	walletB = "2012cb90ca60e8e5d8daf66e2272d2233e0486d557e8c66141ed8920177d7eb7"
)

// names are the proof's fifteen elements in the order of 15.16.
var names = []string{"L", "R", "O", "Z", "H0", "H1", "H2", "W", "W'", "l", "r", "o", "s1", "s2", "zw"}

type challenges struct {
	// Hashes are gamma, beta, alpha, zeta and then the folding challenge, as
	// gnark's verifier hashed them: 32 bytes each, not yet reduced.
	Hashes []string `json:"hashes,omitempty"`
	// Preimages are what went into each of those hashes.
	Preimages []string `json:"preimages,omitempty"`
}

type vector struct {
	Kind         string     `json:"kind"`
	BoxSide      int        `json:"box_side"`
	Wallet       string     `json:"wallet"`
	Givens       []int      `json:"givens"`
	Soln         []int      `json:"solution"`
	Proof        string     `json:"proof"`
	Inputs       []string   `json:"public_inputs"`
	GnarkAccepts bool       `json:"gnark_accepts"`
	Challenges   challenges `json:"challenges"`
}

type damaged struct {
	BoxSide      int        `json:"box_side"`
	Element      int        `json:"element"`
	Name         string     `json:"name"`
	Proof        string     `json:"proof"`
	GnarkAccepts bool       `json:"gnark_accepts"`
	GnarkError   string     `json:"gnark_error"`
	Challenges   challenges `json:"challenges"`
}

// spy is SHA-256 that remembers what it was given before each sum.
type spy struct {
	hash.Hash
	written   bytes.Buffer
	preimages [][]byte
	sums      [][]byte
}

func newSpy() *spy { return &spy{Hash: sha256.New()} }

func (s *spy) Write(p []byte) (int, error) {
	s.written.Write(p)
	return s.Hash.Write(p)
}

func (s *spy) Reset() {
	s.written.Reset()
	s.Hash.Reset()
}

func (s *spy) Sum(b []byte) []byte {
	sum := s.Hash.Sum(nil)
	s.preimages = append(s.preimages, bytes.Clone(s.written.Bytes()))
	s.sums = append(s.sums, sum)
	return append(b, sum...)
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
		Note    string    `json:"note"`
		Scheme  int       `json:"scheme"`
		Vectors []vector  `json:"vectors"`
		Damaged []damaged `json:"damaged"`
		// Prover are proofs of the valid statement made by plonk.Prover, the
		// module the SDKs use, which the program must accept too.
		Prover []vector `json:"prover"`
	}
	out.Scheme = 4
	out.Note = "Proofs of the fourth scheme (PLONK over BLS12-381, gnark) made by circuits/gnark/cmd/plonk-vectors with the committed proving keys and fresh randomness, once, in the 624-byte form of 15.16. kind: valid is the fixtures' statement for the wallet; other_givens is the same wallet and solution with the given at cell 1 emptied; valid_b is the fixtures' statement for the second wallet. givens and solution have one integer per cell, row by row; wallet is 64 hex digits; proof is 1248 (624 bytes); public_inputs are the circuit's public inputs as 32-byte big-endian numbers. challenges are what gnark's verifier hashed and the 32 bytes that came out, for gamma, beta, alpha, zeta and the challenge that folds the openings at zeta, in that order (the last one hashes `gamma` and the points and values of 15.16 in its own order); the join of the two openings has no counterpart in gnark. prover: a proof of the valid statement made by circuits/gnark/plonk, the module the SDKs use, one for each board size, which has no challenges. damaged: copies of the first valid proof of each board size with one element replaced, by another point of the group (a point plus the generator) or by the value plus one, as gnark's own proof object, which gnark's verifier refuses. The wallets are the public keys of the ed25519 seeds 0x51 and 0x52 repeated 32 times."
	for _, box := range []int{2, 3} {
		n := box * box
		size := fmt.Sprintf("%[1]dx%[1]d", n)
		var key plonk.ProvingKey
		var system cs.SparseR1CS
		if err := readFile("keys/plonk/"+size+".pk", func(r *bytes.Reader) error {
			_, err := key.UnsafeReadFrom(r)
			return err
		}); err != nil {
			return err
		}
		if err := readFile("keys/plonk/"+size+".scs", func(r *bytes.Reader) error {
			_, err := system.ReadFrom(r)
			return err
		}); err != nil {
			return err
		}
		solution := make([]byte, n*n)
		givens := make([]byte, n*n)
		pkBytes, err := os.ReadFile("keys/plonk/" + size + ".pk")
		if err != nil {
			return err
		}
		scsBytes, err := os.ReadFile("keys/plonk/" + size + ".scs")
		if err != nil {
			return err
		}
		module, err := plonkprover.New(pkBytes, scsBytes)
		if err != nil {
			return err
		}
		for r := 0; r < n; r++ {
			for c := 0; c < n; c++ {
				i := r*n + c
				solution[i] = byte((box*(r%box)+r/box+c)%n + 1)
				if i%3 != 0 {
					givens[i] = solution[i]
				}
			}
		}
		other := slices.Clone(givens)
		other[1] = 0
		cases := []struct {
			kind, wallet string
			givens       []byte
		}{{"valid", walletA, givens}, {"other_givens", walletA, other}}
		cases = append(cases, struct {
			kind, wallet string
			givens       []byte
		}{"valid_b", walletB, givens})
		for i, c := range cases {
			wallet, err := hex.DecodeString(c.wallet)
			if err != nil {
				return err
			}
			public, secret := prover.Witness(c.givens, solution, wallet)
			proof, err := prove(&system, &key, public, secret)
			if err != nil {
				return err
			}
			bytes_, err := plonkprover.ProofBytes(proof)
			if err != nil {
				return err
			}
			accepts, _, ch := verify(proof, key.Vk, public)
			if !accepts {
				return errors.New("gnark refuses its own proof")
			}
			v := vector{c.kind, box, c.wallet, ints(c.givens), ints(solution), hex.EncodeToString(bytes_), hexes(public), true, ch}
			out.Vectors = append(out.Vectors, v)
			if i == 0 {
				wallet, err := hex.DecodeString(c.wallet)
				if err != nil {
					return err
				}
				made, err := module.Prove(c.givens, solution, wallet)
				if err != nil {
					return err
				}
				out.Prover = append(out.Prover, vector{"prover", box, c.wallet, ints(c.givens), ints(solution), hex.EncodeToString(made), hexes(public), true, challenges{}})
			}
			if i != 0 {
				continue
			}
			for element := range names {
				broken, err := damage(proof, element)
				if err != nil {
					return err
				}
				accepts, why, ch := verify(broken, key.Vk, public)
				if accepts {
					return fmt.Errorf("gnark accepts the proof damaged at %s", names[element])
				}
				text, err := plonkprover.ProofBytes(broken)
				if err != nil {
					return err
				}
				// The proof the program reads is not the proof object: it
				// leaves out the linearised value, which is not damaged here.
				ch.Preimages = nil
				out.Damaged = append(out.Damaged, damaged{box, element, names[element], hex.EncodeToString(text), false, why, ch})
			}
		}
	}
	text, err := json.MarshalIndent(out, "", " ")
	if err != nil {
		return err
	}
	fmt.Println(string(text))
	return nil
}

func readFile(path string, read func(*bytes.Reader) error) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return read(bytes.NewReader(data))
}

func prove(system *cs.SparseR1CS, key *plonk.ProvingKey, public, secret []fr.Element) (*plonk.Proof, error) {
	full, err := witness.New(ecc.BLS12_381.ScalarField())
	if err != nil {
		return nil, err
	}
	values := make(chan any)
	go func() {
		defer close(values)
		for _, value := range slices.Concat(public, secret) {
			values <- value
		}
	}()
	if err := full.Fill(len(public), len(secret), values); err != nil {
		return nil, err
	}
	return plonk.Prove(system, key, full)
}

// verify runs gnark's verifier with the spies and returns its verdict, its
// error and what it hashed.
func verify(proof *plonk.Proof, key *plonk.VerifyingKey, public []fr.Element) (bool, string, challenges) {
	challengeHash, foldHash := newSpy(), newSpy()
	err := plonk.Verify(proof, key, fr.Vector(public),
		backend.WithVerifierChallengeHashFunction(challengeHash),
		backend.WithVerifierKZGFoldingHashFunction(foldHash))
	var ch challenges
	for _, s := range []*spy{challengeHash, foldHash} {
		for i := range s.sums {
			ch.Hashes = append(ch.Hashes, hex.EncodeToString(s.sums[i]))
			ch.Preimages = append(ch.Preimages, hex.EncodeToString(s.preimages[i]))
		}
	}
	if err != nil {
		return false, err.Error(), ch
	}
	return true, "", ch
}

// damage returns a copy of the proof with one element changed.
func damage(proof *plonk.Proof, element int) (*plonk.Proof, error) {
	copied := *proof
	copied.BatchedProof.ClaimedValues = slices.Clone(proof.BatchedProof.ClaimedValues)
	_, _, g1, _ := bls12381.Generators()
	shift := func(point *bls12381.G1Affine) {
		var sum bls12381.G1Jac
		sum.FromAffine(point)
		var generator bls12381.G1Jac
		generator.FromAffine(&g1)
		sum.AddAssign(&generator)
		point.FromJacobian(&sum)
	}
	one := fr.One()
	points := []*bls12381.G1Affine{
		&copied.LRO[0], &copied.LRO[1], &copied.LRO[2], &copied.Z,
		&copied.H[0], &copied.H[1], &copied.H[2],
		&copied.BatchedProof.H, &copied.ZShiftedOpening.H,
	}
	switch {
	case element < len(points):
		shift(points[element])
	case element < 14:
		value := &copied.BatchedProof.ClaimedValues[element-9+1]
		value.Add(value, &one)
	case element == 14:
		copied.ZShiftedOpening.ClaimedValue.Add(&copied.ZShiftedOpening.ClaimedValue, &one)
	default:
		return nil, errors.New("no such element")
	}
	return &copied, nil
}

func hexes(values []fr.Element) []string {
	out := make([]string, len(values))
	for i, v := range values {
		b := v.Bytes()
		out[i] = hex.EncodeToString(b[:])
	}
	return out
}

func ints(b []byte) []int {
	out := make([]int, len(b))
	for i, v := range b {
		out[i] = int(v)
	}
	return out
}
