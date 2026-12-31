// Package circuit is Statement v1 of the specification (15.3) in gnark: the
// rules of 15.12, written once for every board size.
package circuit

import (
	"math/big"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/constraint"
	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/frontend/cs/r1cs"
	"github.com/consensys/gnark/frontend/cs/scs"
)

// ChunkLen is the number of bytes packed into one public input (15.3).
const ChunkLen = 31

// walletLen is the length of a Solana address.
const walletLen = 32

// Circuit is the statement for a board of side BoxSide * BoxSide. The order of
// the fields is the order of the witness, which package prover writes by hand.
type Circuit struct {
	// Wallet and Givens are the packed public inputs, in the order the program
	// passes them.
	Wallet []frontend.Variable `gnark:",public"`
	Givens []frontend.Variable `gnark:",public"`

	// Cells is the solution and Clues the givens, one variable per cell in
	// row-major order; an empty clue is 0.
	Cells []frontend.Variable
	Clues []frontend.Variable

	boxSide int
}

// New returns the circuit of a board size, with no values.
func New(boxSide int) *Circuit {
	cells := boxSide * boxSide * boxSide * boxSide
	return &Circuit{
		Wallet:  make([]frontend.Variable, chunks(walletLen)),
		Givens:  make([]frontend.Variable, chunks(cells)),
		Cells:   make([]frontend.Variable, cells),
		Clues:   make([]frontend.Variable, cells),
		boxSide: boxSide,
	}
}

// CompilePlonk builds the gates of a board size for PLONK (15.16).
func CompilePlonk(boxSide int) (constraint.ConstraintSystem, error) {
	return frontend.Compile(ecc.BLS12_381.ScalarField(), scs.NewBuilder, New(boxSide))
}

// Compile builds the constraint system of a board size.
func Compile(boxSide int) (constraint.ConstraintSystem, error) {
	return frontend.Compile(ecc.BLS12_381.ScalarField(), r1cs.NewBuilder, New(boxSide))
}

// Define writes the rules of 15.12.
func (c *Circuit) Define(api frontend.API) error {
	side := c.boxSide * c.boxSide
	for i, cell := range c.Cells {
		// A clue is 0 or its cell.
		api.AssertIsEqual(api.Mul(c.Clues[i], api.Sub(cell, c.Clues[i])), 0)
		// A cell is one of 1 to side.
		product := api.Sub(cell, 1)
		for value := 2; value <= side; value++ {
			product = api.Mul(product, api.Sub(cell, value))
		}
		api.AssertIsEqual(product, 0)
	}
	// Two cells that see each other differ: their difference has an inverse.
	for i := range c.Cells {
		for j := i + 1; j < len(c.Cells); j++ {
			if c.see(i, j) {
				api.Inverse(api.Sub(c.Cells[i], c.Cells[j]))
			}
		}
	}
	// The packed clues are the public givens.
	for k, given := range c.Givens {
		var packed frontend.Variable = 0
		weight := big.NewInt(1)
		for _, clue := range c.Clues[k*ChunkLen : min((k+1)*ChunkLen, len(c.Clues))] {
			packed = api.Add(packed, api.Mul(clue, weight))
			weight = new(big.Int).Lsh(weight, 8)
		}
		api.AssertIsEqual(packed, given)
	}
	// Every public input is a factor in a constraint of its own. gnark adds no
	// such row by itself, and a proof is tied to its public inputs only if none
	// of them could be left out of the first factors (15.14).
	for _, input := range append(append([]frontend.Variable{}, c.Wallet...), c.Givens...) {
		api.Mul(input, input)
	}
	return nil
}

// see reports whether two cells share a row, a column or a box.
func (c *Circuit) see(i, j int) bool {
	side := c.boxSide * c.boxSide
	row, column := i/side, i%side
	otherRow, otherColumn := j/side, j%side
	sameBox := row/c.boxSide == otherRow/c.boxSide && column/c.boxSide == otherColumn/c.boxSide
	return row == otherRow || column == otherColumn || sameBox
}

func chunks(length int) int {
	return (length + ChunkLen - 1) / ChunkLen
}
