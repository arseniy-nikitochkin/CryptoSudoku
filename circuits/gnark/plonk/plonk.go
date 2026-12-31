// Package plonk makes the proofs of the PLONK scheme and writes proofs and
// verifying keys as the program reads them (15.16). Like package prover, it does
// not import the circuit or gnark's compiler.
package plonk

import (
	"bytes"
	"errors"
	"fmt"
	"slices"

	"github.com/consensys/gnark-crypto/ecc"
	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark/backend"
	plonk "github.com/consensys/gnark/backend/plonk/bls12-381"
	"github.com/consensys/gnark/backend/witness"
	cs "github.com/consensys/gnark/constraint/bls12-381"

	"sudoku-bounty/circuits/gnark/prover"
)

const (
	walletLen = 32

	// ProofLen is nine points in G1, compressed (48 bytes each), then six field
	// elements (32 bytes each).
	ProofLen = 9*48 + 6*32
)

// ErrProof is a proof of a circuit with commitments, which the program does not
// verify.
var ErrProof = errors.New("the proof does not have the form the program reads")

// Prover holds the proving key and the constraint system of one board size.
type Prover struct {
	key    plonk.ProvingKey
	system cs.SparseR1CS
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
	// The public inputs take rows of their own ahead of the gates.
	rows := p.system.GetNbConstraints() + p.system.GetNbPublicVariables()
	if p.key.Vk == nil || p.key.Vk.Size != ecc.NextPowerOfTwo(uint64(rows)) ||
		p.key.Vk.NbPublicVariables != uint64(p.system.GetNbPublicVariables()) ||
		uint64(len(p.key.Kzg.G1)) != p.key.Vk.Size+3 || uint64(len(p.key.KzgLagrange.G1)) != p.key.Vk.Size {
		return nil, prover.ErrFiles
	}
	return p, nil
}

// Prove returns the proof as the program reads it. givens and solution have one
// byte per cell; wallet is the solver's address. gnark draws the proof's
// randomness from crypto/rand, which is the browser's or the system's source.
func (p *Prover) Prove(givens, solution, wallet []byte) ([]byte, error) {
	public, secret := prover.Witness(givens, solution, wallet)
	if len(wallet) != walletLen || len(givens) != len(solution) ||
		len(public) != p.system.GetNbPublicVariables() || len(secret) != p.system.GetNbSecretVariables() {
		return nil, prover.ErrStatement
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
	// gnark solves the whole circuit first and stops at a wrong solution. By
	// default it leaves the parts of the quotient unblinded, and the proof is then
	// not zero-knowledge: the option blinds them.
	proof, err := plonk.Prove(&p.system, &p.key, full, backend.WithStatisticalZeroKnowledge())
	var broken *cs.UnsatisfiedConstraintError
	if errors.As(err, &broken) {
		return nil, prover.ErrSolution
	}
	if err != nil {
		return nil, err
	}
	return ProofBytes(proof)
}

// ProofBytes writes a proof in the order of 15.16. It leaves out the value of
// the linearised polynomial, which the program computes itself.
func ProofBytes(proof *plonk.Proof) ([]byte, error) {
	claimed := proof.BatchedProof.ClaimedValues
	if len(proof.Bsb22Commitments) != 0 || len(claimed) != 6 {
		return nil, ErrProof
	}
	out := make([]byte, 0, ProofLen)
	for _, point := range []*bls12381.G1Affine{
		&proof.LRO[0], &proof.LRO[1], &proof.LRO[2], &proof.Z,
		&proof.H[0], &proof.H[1], &proof.H[2],
		&proof.BatchedProof.H, &proof.ZShiftedOpening.H,
	} {
		compressed := point.Bytes()
		out = append(out, compressed[:]...)
	}
	for _, value := range append(slices.Clone(claimed[1:]), proof.ZShiftedOpening.ClaimedValue) {
		bigEndian := value.Bytes()
		out = append(out, bigEndian[:]...)
	}
	return out, nil
}

// VerifyingKeyBytes writes a key as the program reads it after the marker: S1,
// S2, S3, Ql, Qr, Qm, Qo, Qk and the ceremony's secret in G2, uncompressed, then
// 1/n, omega and the coset shift. It refuses a key with commitments, with
// another number of public inputs or another domain than the board size has, over
// other generators than the program's, or with a point off its curve, outside its subgroup or,
// except for the Q points, at infinity.
func VerifyingKeyBytes(boxSide int, key *plonk.VerifyingKey) ([]byte, error) {
	cells := boxSide * boxSide * boxSide * boxSide
	public, _ := prover.Witness(make([]byte, cells), nil, make([]byte, walletLen))
	_, _, g1, g2 := bls12381.Generators()
	if len(key.Qcp) != 0 || len(key.CommitmentConstraintIndexes) != 0 ||
		key.NbPublicVariables != uint64(len(public)) || !hasDomain(boxSide, key) ||
		!key.Kzg.G1.Equal(&g1) || !key.Kzg.G2[0].Equal(&g2) {
		return nil, prover.ErrKey
	}
	var out []byte
	for i, point := range []*bls12381.G1Affine{
		&key.S[0], &key.S[1], &key.S[2], &key.Ql, &key.Qr, &key.Qm, &key.Qo, &key.Qk,
	} {
		isSelector := i >= len(key.S)
		if !point.IsOnCurve() || !point.IsInSubGroup() || point.IsInfinity() && !isSelector {
			return nil, prover.ErrKey
		}
		raw := point.RawBytes()
		out = append(out, raw[:]...)
	}
	secret := &key.Kzg.G2[1]
	if !secret.IsOnCurve() || !secret.IsInSubGroup() || secret.IsInfinity() {
		return nil, prover.ErrKey
	}
	raw := secret.RawBytes()
	out = append(out, raw[:]...)
	for _, value := range []fr.Element{key.SizeInv, key.Generator, key.CosetShift} {
		bigEndian := value.Bytes()
		out = append(out, bigEndian[:]...)
	}
	return out, nil
}

// hasDomain tells whether the key's domain is the one the program's scheme table
// has for the board size: 2^9 for 4x4 and 2^12 for 9x9. 1/n must be the inverse
// of its size n, and omega must have the order n, so its power n/2 is -1.
func hasDomain(boxSide int, key *plonk.VerifyingKey) bool {
	logSize, ok := map[int]int{2: 9, 3: 12}[boxSide]
	if !ok || key.Size != 1<<logSize {
		return false
	}
	var size, one, minusOne fr.Element
	size.SetUint64(key.Size)
	one.SetOne()
	minusOne.Neg(&one)
	power := key.Generator
	for range logSize - 1 {
		power.Square(&power)
	}
	return size.Mul(&size, &key.SizeInv).Equal(&one) && power.Equal(&minusOne)
}
