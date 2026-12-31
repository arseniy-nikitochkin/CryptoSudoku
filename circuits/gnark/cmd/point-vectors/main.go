// Command point-vectors prints points of BLS12-381 in the forms the Circom
// package works with: snarkjs's decimal coordinates, the compressed encoding of
// the Zcash specification and the uncompressed one, all written by gnark-crypto,
// which is independent of the TypeScript encoder they test. It also prints one
// point of each group that is on its curve and outside its subgroup. The output
// is committed as sdk/ts-prover-circom/tests/support/points.json, formatted by
// the package's biome:
//
//	go run ./cmd/point-vectors > ../../sdk/ts-prover-circom/tests/support/points.json
package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"

	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fp"
)

func dec(e *fp.Element) string { var b big.Int; e.BigInt(&b); return b.String() }

type g1 struct {
	Point      [3]string `json:"point"`
	Compressed string    `json:"compressed"`
	Raw        string    `json:"raw"`
}
type g2 struct {
	Point      [3][2]string `json:"point"`
	Compressed string       `json:"compressed"`
	Raw        string       `json:"raw"`
}

func mk1(p bls12381.G1Affine) g1 {
	c := p.Bytes()
	r := p.RawBytes()
	return g1{[3]string{dec(&p.X), dec(&p.Y), "1"}, hex.EncodeToString(c[:]), hex.EncodeToString(r[:])}
}
func mk2(p bls12381.G2Affine) g2 {
	c := p.Bytes()
	r := p.RawBytes()
	return g2{[3][2]string{{dec(&p.X.A0), dec(&p.X.A1)}, {dec(&p.Y.A0), dec(&p.Y.A1)}, {"1", "0"}}, hex.EncodeToString(c[:]), hex.EncodeToString(r[:])}
}

func main() {
	_, _, a, b := bls12381.Generators()
	var out struct {
		G1    []g1 `json:"g1"`
		G2    []g2 `json:"g2"`
		BadG1 g1   `json:"g1OutsideSubgroup"`
		BadG2 g2   `json:"g2OutsideSubgroup"`
	}
	for k := int64(1); k <= 6; k++ {
		var p bls12381.G1Affine
		p.ScalarMultiplication(&a, big.NewInt(k*k*7919+k))
		var q bls12381.G2Affine
		q.ScalarMultiplication(&b, big.NewInt(k*k*104729+k))
		var np bls12381.G1Affine
		np.Neg(&p)
		var nq bls12381.G2Affine
		nq.Neg(&q)
		out.G1 = append(out.G1, mk1(p), mk1(np))
		out.G2 = append(out.G2, mk2(q), mk2(nq))
	}
	out.G1 = append(out.G1, mk1(a))
	out.G2 = append(out.G2, mk2(b))
	// outside the subgroup
	var four fp.Element
	four.SetUint64(4)
	for x := uint64(1); ; x++ {
		var p bls12381.G1Affine
		p.X.SetUint64(x)
		var rhs fp.Element
		rhs.Square(&p.X).Mul(&rhs, &p.X).Add(&rhs, &four)
		if p.Y.Sqrt(&rhs) == nil {
			continue
		}
		if p.IsOnCurve() && !p.IsInSubGroup() {
			out.BadG1 = mk1(p)
			break
		}
	}
	bb := b.Y
	bb.Square(&bb)
	cube := b.X
	cube.Square(&cube).Mul(&cube, &b.X)
	bb.Sub(&bb, &cube)
	for x := uint64(1); ; x++ {
		var p bls12381.G2Affine
		p.X.A0.SetUint64(x)
		rhs := p.X
		rhs.Square(&rhs).Mul(&rhs, &p.X).Add(&rhs, &bb)
		if rhs.Legendre() != 1 {
			continue
		}
		p.Y.Sqrt(&rhs)
		if p.IsOnCurve() && !p.IsInSubGroup() {
			out.BadG2 = mk2(p)
			break
		}
	}
	j, _ := json.MarshalIndent(out, "", " ")
	fmt.Println(string(j))
}
