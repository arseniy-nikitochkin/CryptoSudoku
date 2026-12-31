package circuit_test

// Tests of the circuit compiled for PLONK, the fourth scheme (spec 15.16): the
// same adversarial witnesses as for the Groth16 systems (circuit_test.go), set
// directly in the sparse constraint system, one broken rule at a time, which the
// system must refuse. The reference answers are those of circuit_test.go.

import (
	"bytes"
	"fmt"
	"math/big"
	"math/rand/v2"
	"os"
	"sync"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/backend/plonk"
	"github.com/consensys/gnark/constraint"
	csbls "github.com/consensys/gnark/constraint/bls12-381"

	"sudoku-bounty/circuits/gnark/circuit"
)

var (
	plonkSystems [5]constraint.ConstraintSystem
	plonkOnce    [5]sync.Once
)

func plonkSystem(t testing.TB, box int) constraint.ConstraintSystem {
	t.Helper()
	plonkOnce[box].Do(func() {
		var err error
		plonkSystems[box], err = circuit.CompilePlonk(box)
		if err != nil {
			panic(err)
		}
	})
	return plonkSystems[box]
}

// plonkBoxes are the sizes with a key: a 16x16 board needs a larger ceremony.
var plonkBoxes = []int{2, 3}

// stride thins the pairs of the larger board.
func stride(box int) int {
	if box >= 3 {
		return 4
	}
	return 1
}

func TestPlonkGateCountsAndSetSizes(t *testing.T) {
	// Spec 15.16: the gates, and the points of the ceremony's set that each
	// needs, which is three more than the power of two that holds the gates and
	// the public inputs.
	type row struct{ gates, points, size int }
	want := map[int]row{2: {307, 515, 512}, 3: {3407, 4099, 4096}, 4: {19211, 32771, 32768}}
	for _, box := range boxSides {
		sys := plonkSystem(t, box)
		w := want[box]
		if got := sys.GetNbConstraints(); got != w.gates {
			t.Errorf("box %d: %d gates, spec 15.16 says %d", box, got, w.gates)
		}
		points, size := plonk.SRSSize(sys)
		if points != w.points || size != w.size {
			t.Errorf("box %d: %d points and a domain of %d, spec 15.16 says %d and %d", box, points, size, w.points, w.size)
		}
	}
}

func TestPlonkPublicInputCounts(t *testing.T) {
	// Spec 15.3: 3, 5 and 11 public inputs. PLONK has no constant among them.
	want := map[int]int{2: 3, 3: 5, 4: 11}
	for _, box := range boxSides {
		if got := plonkSystem(t, box).GetNbPublicVariables(); got != want[box] {
			t.Errorf("box %d: %d public inputs, spec 15.3 says %d", box, got, want[box])
		}
	}
}

func TestPlonkAnHonestWitnessIsAccepted(t *testing.T) {
	for _, box := range boxSides {
		cells := solution(box)
		none := make([]int, len(cells))
		all := append([]int(nil), cells...)
		for name, clues := range map[string][]int{"no givens": none, "every third": cluesOf(cells), "all givens": all} {
			accepted(t, plonkSystem(t, box), newStatement(box, cells, clues), fmt.Sprintf("plonk, box %d, %s", box, name))
		}
	}
}

// Another valid grid is a solution too: the digits renamed, and the rows of a
// band permuted. The system must not be tied to the one grid of the fixtures.
func TestPlonkOtherValidGridsAreAccepted(t *testing.T) {
	for _, box := range plonkBoxes {
		n := box * box
		rng := rand.New(rand.NewPCG(7, uint64(box)))
		for range 5 {
			names := rng.Perm(n)
			band := rng.Perm(box)
			base := solution(box)
			cells := make([]int, len(base))
			for r := 0; r < n; r++ {
				// Rows move inside their band, columns stay.
				src := (r/box)*box + band[r%box]
				for c := 0; c < n; c++ {
					cells[r*n+c] = names[base[src*n+c]-1] + 1
				}
			}
			if k := conflicts(box, cells); k != 0 {
				t.Fatalf("box %d: the test's grid has %d conflicts", box, k)
			}
			accepted(t, plonkSystem(t, box), newStatement(box, cells, cluesOf(cells)), fmt.Sprintf("plonk, box %d, a renamed grid", box))
		}
	}
}

// Rule: each cell is from 1 to n.
func TestPlonkEveryCellOutsideItsRangeIsRefused(t *testing.T) {
	for _, box := range plonkBoxes {
		n := box * box
		sys := plonkSystem(t, box)
		base := newStatement(box, solution(box), cluesOf(solution(box)))
		field := ecc.BLS12_381.ScalarField()
		minusOne := new(big.Int).Sub(field, big.NewInt(1))
		cells := len(base.cells)
		bad := []*big.Int{big.NewInt(0), big.NewInt(int64(n + 1)), big.NewInt(255), minusOne}
		parallel(cells, func(k int) {
			for _, value := range bad {
				s := base.clone()
				s.cells[k] = value
				s.clues[k] = big.NewInt(0)
				s.repack()
				refused(t, sys, s, fmt.Sprintf("plonk, box %d, cell %d = %v", box, k, value))
			}
		})
	}
}

// Rule: each given is 0 or its cell.
func TestPlonkEveryGivenThatIsNeitherZeroNorItsCellIsRefused(t *testing.T) {
	for _, box := range plonkBoxes {
		n := box * box
		sys := plonkSystem(t, box)
		cells := solution(box)
		base := newStatement(box, cells, make([]int, len(cells)))
		parallel(len(cells), func(k int) {
			for name, clue := range map[string]int{
				"another value": cells[k]%n + 1,
				"cell + 256":    cells[k] + 256,
			} {
				s := base.clone()
				s.clues[k] = big.NewInt(int64(clue))
				s.repack()
				refused(t, sys, s, fmt.Sprintf("plonk, box %d, cell %d, a given that is %s", box, k, name))
			}
		})
	}
}

// Rule: the packed givens equal the public input, byte by byte.
func TestPlonkEveryByteOfThePackedGivensIsBoundToThePublicInput(t *testing.T) {
	for _, box := range plonkBoxes {
		sys := plonkSystem(t, box)
		cells := solution(box)
		base := newStatement(box, cells, cluesOf(cells))
		accepted(t, sys, base, fmt.Sprintf("plonk, box %d, base", box))
		parallel(len(cells), func(k int) {
			chunk, byteInChunk := k/31, k%31
			delta := new(big.Int).Lsh(big.NewInt(1), uint(8*byteInChunk))
			for _, sign := range []int64{1, -1} {
				s := base.clone()
				s.givens[chunk] = new(big.Int).Add(s.givens[chunk], new(big.Int).Mul(delta, big.NewInt(sign)))
				if s.givens[chunk].Sign() < 0 {
					s.givens[chunk].Add(s.givens[chunk], ecc.BLS12_381.ScalarField())
				}
				refused(t, sys, s, fmt.Sprintf("plonk, box %d, chunk %d, byte %d, sign %d", box, chunk, byteInChunk, sign))
			}
			s := base.clone()
			if base.clues[k].Sign() == 0 {
				s.clues[k] = new(big.Int).Set(base.cells[k])
			} else {
				s.clues[k] = big.NewInt(0)
			}
			refused(t, sys, s, fmt.Sprintf("plonk, box %d, cell %d, a clue that the public input does not hold", box, k))
		})
	}
}

// Rule: cells that see each other differ. Every pair that sees each other, made
// equal, is refused (all pairs on the 4x4 board, every fourth on the 9x9).
func TestPlonkTwoCellsThatSeeEachOtherAndAreEqualAreRefused(t *testing.T) {
	for _, box := range plonkBoxes {
		sys := plonkSystem(t, box)
		cells := solution(box)
		see, _ := pairs(box, stride(box), 1)
		base := newStatement(box, cells, make([]int, len(cells)))
		parallel(len(see), func(k int) {
			i, j := see[k][0], see[k][1]
			s := base.clone()
			s.cells[i] = new(big.Int).Set(s.cells[j])
			refused(t, sys, s, fmt.Sprintf("plonk, box %d, cells %d and %d equal", box, i, j))
		})
	}
}

// Rule: only the cells that see each other differ. The solution has equal
// cells that do not see each other, and the system accepts it.
func TestPlonkTheSolutionHasEqualCellsThatDoNotSeeEachOtherAndIsAccepted(t *testing.T) {
	for _, box := range plonkBoxes {
		cells := solution(box)
		_, other := pairs(box, 1, 1)
		equal := 0
		for _, p := range other {
			if cells[p[0]] == cells[p[1]] {
				equal++
			}
		}
		if equal == 0 {
			t.Fatalf("box %d: the fixture has no equal cells that do not see each other", box)
		}
		accepted(t, plonkSystem(t, box), newStatement(box, cells, cluesOf(cells)), fmt.Sprintf("plonk, box %d", box))
	}
}

// The wallet is bound by the squares of the public inputs (spec 15.14): each
// public input appears in a gate of its own that multiplies it by itself.
func TestPlonkEveryPublicInputHasItsSquareGate(t *testing.T) {
	for _, box := range boxSides {
		sys := plonkSystem(t, box)
		sparse, ok := sys.(interface{ GetSparseR1Cs() []constraint.SparseR1C })
		if !ok {
			t.Fatal("the system is not a sparse R1CS")
		}
		inputs := sys.GetNbPublicVariables()
		gates := sparse.GetSparseR1Cs()
		for input := 0; input < inputs; input++ {
			found := 0
			for _, g := range gates {
				if g.XA == uint32(input) && g.XB == uint32(input) && g.QM != 0 {
					found++
				}
			}
			if found == 0 {
				t.Errorf("plonk, box %d: public input %d has no gate that multiplies it by itself", box, input)
			}
		}
	}
}

// The compiled system committed beside the proving key is the circuit's.
func TestPlonkAFreshCompileEqualsTheCommittedConstraintSystem(t *testing.T) {
	for _, box := range plonkBoxes {
		name := fmt.Sprintf("../keys/plonk/%[1]dx%[1]d.scs", box*box)
		committed, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		var fresh bytes.Buffer
		if _, err := plonkSystem(t, box).WriteTo(&fresh); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(fresh.Bytes(), committed) {
			t.Errorf("%s: a fresh compile is %d bytes and differs from the committed %d bytes", name, fresh.Len(), len(committed))
		}
	}
}

// The committed constraint system refuses the same witnesses as a fresh one.
func TestPlonkTheCommittedConstraintSystemRefusesAWrongSolution(t *testing.T) {
	for _, box := range plonkBoxes {
		name := fmt.Sprintf("../keys/plonk/%[1]dx%[1]d.scs", box*box)
		file, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		committed := new(csbls.SparseR1CS)
		if _, err := committed.ReadFrom(bytes.NewReader(file)); err != nil {
			t.Fatal(err)
		}
		cells := solution(box)
		good := newStatement(box, cells, cluesOf(cells))
		accepted(t, committed, good, fmt.Sprintf("%s, honest", name))
		rng := rand.New(rand.NewPCG(1, uint64(box)))
		for range 20 {
			s := good.clone()
			for {
				i, j := rng.IntN(len(cells)), rng.IntN(len(cells))
				if i != j && sees(box, i, j) {
					s.cells[i] = new(big.Int).Set(s.cells[j])
					s.clues[i] = big.NewInt(0)
					break
				}
			}
			s.repack()
			refused(t, committed, s, name)
		}
	}
}
