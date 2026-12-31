// Package prover makes the proofs of the scheme and writes proofs and verifying
// keys as the program reads them (15.11). It does not import the circuit or
// gnark's compiler, which keeps the browser module small.
package prover

import (
	"bytes"
	"errors"
	"fmt"
	"slices"

	"github.com/consensys/gnark-crypto/ecc"
	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	groth16 "github.com/consensys/gnark/backend/groth16/bls12-381"
	"github.com/consensys/gnark/backend/witness"
	cs "github.com/consensys/gnark/constraint/bls12-381"
)

const (
	chunkLen  = 31
	walletLen = 32

	// ProofLen is A in G1 (48 bytes), B in G2 (96) and C in G1 (48), compressed.
	ProofLen = 192
)

var (
	// ErrFiles is a proving key and a constraint system of different circuits.
	ErrFiles = errors.New("the proving key and the constraint system are not for the same board size")
	// ErrStatement is a board or wallet of the wrong length for the key.
	ErrStatement = errors.New("the board or the wallet does not have the length this key is for")
	// ErrSolution is a solution that breaks a rule or does not match the givens.
	ErrSolution = errors.New("the solution does not solve this puzzle")
	// ErrKey is a verifying key the program must not be given.
	ErrKey = errors.New("the verifying key has an invalid point, the wrong number of points or a commitment")
)

// Prover holds the proving key and the constraint system of one board size.
type Prover struct {
	key    groth16.ProvingKey
	system cs.R1CS
}

// New reads the two files of a board size. The key's points are not checked:
// use only files whose hash is known.
func New(key, system []byte) (*Prover, error) {
	p := new(Prover)
	if _, err := p.key.UnsafeReadFrom(bytes.NewReader(key)); err != nil {
		return nil, fmt.Errorf("the proving key: %w", err)
	}
	if _, err := p.system.ReadFrom(bytes.NewReader(system)); err != nil {
		return nil, fmt.Errorf("the constraint system: %w", err)
	}
	// gnark ends the whole program when it proves with files of two circuits.
	wires := p.system.GetNbPublicVariables() + p.system.GetNbSecretVariables() + p.system.GetNbInternalVariables()
	rows := ecc.NextPowerOfTwo(uint64(p.system.GetNbConstraints()))
	if len(p.key.InfinityA) != wires || p.key.Domain.Cardinality != rows {
		return nil, ErrFiles
	}
	return p, nil
}

// Prove returns the proof as the program reads it. givens and solution have one
// byte per cell; wallet is the solver's address. gnark draws the proof's
// randomness from crypto/rand, which is the browser's or the system's source.
func (p *Prover) Prove(givens, solution, wallet []byte) ([]byte, error) {
	public, secret := Witness(givens, solution, wallet)
	// The constant 1 counts as a public variable of the system.
	if len(wallet) != walletLen || len(givens) != len(solution) ||
		len(public)+1 != p.system.GetNbPublicVariables() || len(secret) != p.system.GetNbSecretVariables() {
		return nil, ErrStatement
	}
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
	proof, err := groth16.Prove(&p.system, &p.key, full)
	var broken *cs.UnsatisfiedConstraintError
	if errors.As(err, &broken) {
		return nil, ErrSolution
	}
	if err != nil {
		return nil, err
	}
	return ProofBytes(proof)
}

// Witness returns the public inputs and the secret values in the order of the
// circuit's fields: wallet and givens in chunks of 31 bytes read as
// little-endian numbers, then the cells, then the clues.
func Witness(givens, solution, wallet []byte) (public, secret []fr.Element) {
	for _, packed := range [][]byte{wallet, givens} {
		for chunk := range slices.Chunk(packed, chunkLen) {
			bigEndian := slices.Clone(chunk)
			slices.Reverse(bigEndian)
			public = append(public, *new(fr.Element).SetBytes(bigEndian))
		}
	}
	for _, cell := range slices.Concat(solution, givens) {
		secret = append(secret, fr.NewElement(uint64(cell)))
	}
	return public, secret
}

// ProofBytes writes a proof of three points. gnark's encoding of BLS12-381 is
// the program's: compressed, big-endian, flags in the top bits (Zcash).
func ProofBytes(proof *groth16.Proof) ([]byte, error) {
	if len(proof.Commitments) != 0 {
		return nil, errors.New("the proof has a commitment, which the program does not verify")
	}
	a, b, c := proof.Ar.Bytes(), proof.Bs.Bytes(), proof.Krs.Bytes()
	return slices.Concat(a[:], b[:], c[:]), nil
}

// VerifyingKeyBytes writes a key as the program reads it, uncompressed: -alpha,
// beta, -gamma, -delta, then one G1 point for the constant and one per public
// input. It refuses a key with a commitment, with another number of points than
// the board size needs, or with a point off its curve, outside its subgroup or
// at infinity.
func VerifyingKeyBytes(boxSide int, key *groth16.VerifyingKey) ([]byte, error) {
	cells := boxSide * boxSide * boxSide * boxSide
	inputs := (walletLen+chunkLen-1)/chunkLen + (cells+chunkLen-1)/chunkLen
	if len(key.CommitmentKeys) != 0 || len(key.PublicAndCommitmentCommitted) != 0 || len(key.G1.K) != inputs+1 {
		return nil, ErrKey
	}
	var alpha bls12381.G1Affine
	var gamma, delta bls12381.G2Affine
	alpha.Neg(&key.G1.Alpha)
	gamma.Neg(&key.G2.Gamma)
	delta.Neg(&key.G2.Delta)

	var out []byte
	appendG1 := func(p *bls12381.G1Affine) bool {
		raw := p.RawBytes()
		out = append(out, raw[:]...)
		return !p.IsInfinity() && p.IsOnCurve() && p.IsInSubGroup()
	}
	appendG2 := func(p *bls12381.G2Affine) bool {
		raw := p.RawBytes()
		out = append(out, raw[:]...)
		return !p.IsInfinity() && p.IsOnCurve() && p.IsInSubGroup()
	}
	valid := appendG1(&alpha) && appendG2(&key.G2.Beta) && appendG2(&gamma) && appendG2(&delta)
	for i := range key.G1.K {
		valid = valid && appendG1(&key.G1.K[i])
	}
	if !valid {
		return nil, ErrKey
	}
	return out, nil
}
