package circuit_test

// Tests of the circuit of the second scheme (spec 15.3, 15.12, 15.13, 15.14).
//
// Witnesses are set directly in the constraint system and not through the
// honest witness generator: each one breaks one instance of one rule and
// nothing else, and the system must refuse it. The reference answers (which
// cells see each other, what a solution is, how givens are packed) are written
// here again from the specification and do not use the code under test.

import (
	"bytes"
	"errors"
	"fmt"
	"math/big"
	"math/rand/v2"
	"os"
	"sync"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/constraint"
	csbls "github.com/consensys/gnark/constraint/bls12-381"
	"github.com/consensys/gnark/frontend"

	"sudoku-bounty/circuits/gnark/circuit"
)

var boxSides = []int{2, 3, 4}

// ---------------------------------------------------------------------------
// The reference
// ---------------------------------------------------------------------------

// sees reports whether two cells share a row, a column or a box (spec 15.12).
func sees(box, i, j int) bool {
	n := box * box
	ri, ci, rj, cj := i/n, i%n, j/n, j%n
	return ri == rj || ci == cj || (ri/box == rj/box && ci/box == cj/box)
}

// solution is a valid grid of a board of box*box cells a side.
func solution(box int) []int {
	n := box * box
	cells := make([]int, n*n)
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			cells[r*n+c] = (box*(r%box)+r/box+c)%n + 1
		}
	}
	return cells
}

// cluesOf takes every third cell of a grid as a given and leaves the others empty.
func cluesOf(cells []int) []int {
	clues := make([]int, len(cells))
	for i := range cells {
		if i%3 == 0 {
			clues[i] = cells[i]
		}
	}
	return clues
}

func conflicts(box int, cells []int) int {
	count := 0
	for i := range cells {
		for j := i + 1; j < len(cells); j++ {
			if cells[i] == cells[j] && sees(box, i, j) {
				count++
			}
		}
	}
	return count
}

// statement is a full witness: the public inputs are derived from the clues and
// the wallet by the rule of spec 15.3 and can then be overridden.
type statement struct {
	box    int
	wallet []*big.Int
	givens []*big.Int
	cells  []*big.Int
	clues  []*big.Int
}

func bigs(values []int) []*big.Int {
	out := make([]*big.Int, len(values))
	for i, v := range values {
		out[i] = big.NewInt(int64(v))
	}
	return out
}

// pack reads chunks of 31 values as the bytes of a little-endian number.
func pack(values []*big.Int) []*big.Int {
	var out []*big.Int
	for start := 0; start < len(values); start += 31 {
		sum := new(big.Int)
		for k := 0; start+k < len(values) && k < 31; k++ {
			term := new(big.Int).Lsh(values[start+k], uint(8*k))
			sum.Add(sum, term)
		}
		out = append(out, sum)
	}
	return out
}

func walletInputs() []*big.Int {
	raw := make([]*big.Int, 32)
	for i := range raw {
		raw[i] = big.NewInt(int64((i*7 + 3) % 256))
	}
	return pack(raw)
}

func newStatement(box int, cells, clues []int) *statement {
	s := &statement{box: box, wallet: walletInputs(), cells: bigs(cells), clues: bigs(clues)}
	s.repack()
	return s
}

func (s *statement) repack() { s.givens = pack(s.clues) }

func (s *statement) clone() *statement {
	copyAll := func(in []*big.Int) []*big.Int {
		out := make([]*big.Int, len(in))
		for i, v := range in {
			out[i] = new(big.Int).Set(v)
		}
		return out
	}
	return &statement{box: s.box, wallet: copyAll(s.wallet), givens: copyAll(s.givens), cells: copyAll(s.cells), clues: copyAll(s.clues)}
}

func (s *statement) assignment() *circuit.Circuit {
	c := circuit.New(s.box)
	for i := range c.Wallet {
		c.Wallet[i] = s.wallet[i]
	}
	for i := range c.Givens {
		c.Givens[i] = s.givens[i]
	}
	for i := range c.Cells {
		c.Cells[i] = s.cells[i]
		c.Clues[i] = s.clues[i]
	}
	return c
}

var (
	systems [5]constraint.ConstraintSystem
	once    [5]sync.Once
)

func system(t testing.TB, box int) constraint.ConstraintSystem {
	t.Helper()
	once[box].Do(func() {
		var err error
		systems[box], err = circuit.Compile(box)
		if err != nil {
			panic(err)
		}
	})
	return systems[box]
}

// run solves the system with the statement's values.
func run(sys constraint.ConstraintSystem, s *statement) error {
	w, err := frontend.NewWitness(s.assignment(), ecc.BLS12_381.ScalarField())
	if err != nil {
		return err
	}
	return sys.IsSolved(w)
}

// refused fails the test unless the system refuses with an unsatisfied constraint.
func refused(t *testing.T, sys constraint.ConstraintSystem, s *statement, what string) {
	t.Helper()
	err := run(sys, s)
	if err == nil {
		t.Errorf("%s: the constraint system accepted the witness", what)
		return
	}
	var broken *csbls.UnsatisfiedConstraintError
	if !errors.As(err, &broken) {
		t.Errorf("%s: refused, but not by an unsatisfied constraint: %v", what, err)
	}
}

func accepted(t *testing.T, sys constraint.ConstraintSystem, s *statement, what string) {
	t.Helper()
	if err := run(sys, s); err != nil {
		t.Errorf("%s: the constraint system refused a witness that breaks no rule: %v", what, err)
	}
}

// parallel runs work(0..n-1) on four goroutines.
func parallel(n int, work func(k int)) {
	next := make(chan int)
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for k := range next {
				work(k)
			}
		}()
	}
	for k := 0; k < n; k++ {
		next <- k
	}
	close(next)
	wg.Wait()
}

// pairs lists the pairs of cells that see each other, and the pairs that do not;
// the second list is thinned by `stride` for the large board.
func pairs(box, seeStride, otherStride int) (see, other [][2]int) {
	cells := box * box * box * box
	nSee, nOther := 0, 0
	for i := 0; i < cells; i++ {
		for j := i + 1; j < cells; j++ {
			if sees(box, i, j) {
				if nSee%seeStride == 0 {
					see = append(see, [2]int{i, j})
				}
				nSee++
			} else {
				if nOther%otherStride == 0 {
					other = append(other, [2]int{i, j})
				}
				nOther++
			}
		}
	}
	return see, other
}

// ---------------------------------------------------------------------------
// The tests
// ---------------------------------------------------------------------------

func TestTheReferenceAgreesWithItself(t *testing.T) {
	for _, box := range boxSides {
		if n := conflicts(box, solution(box)); n != 0 {
			t.Fatalf("box %d: the reference solution has %d conflicts", box, n)
		}
	}
}

func TestConstraintCounts(t *testing.T) {
	// Spec 15.14: gnark's compiler writes some rules as two rows.
	want := map[int]int{2: 156, 3: 1709, 4: 9620}
	for _, box := range boxSides {
		if got := system(t, box).GetNbConstraints(); got != want[box] {
			t.Errorf("box %d: %d constraints, spec 15.14 says %d", box, got, want[box])
		}
	}
}

func TestPublicInputCounts(t *testing.T) {
	// Spec 15.3: 3, 5 and 11 public inputs. The constant counts as a public variable.
	want := map[int]int{2: 3, 3: 5, 4: 11}
	for _, box := range boxSides {
		if got := system(t, box).GetNbPublicVariables() - 1; got != want[box] {
			t.Errorf("box %d: %d public inputs, spec 15.3 says %d", box, got, want[box])
		}
	}
}

func TestAnHonestWitnessIsAccepted(t *testing.T) {
	for _, box := range boxSides {
		cells := solution(box)
		none := make([]int, len(cells))
		all := append([]int(nil), cells...)
		for name, clues := range map[string][]int{"no givens": none, "every third": cluesOf(cells), "all givens": all} {
			accepted(t, system(t, box), newStatement(box, cells, clues), fmt.Sprintf("box %d, %s", box, name))
		}
	}
}

// Rule: each cell is from 1 to n. Every cell, three values outside the range.
func TestEveryCellOutsideItsRangeIsRefused(t *testing.T) {
	for _, box := range boxSides {
		n := box * box
		sys := system(t, box)
		base := newStatement(box, solution(box), cluesOf(solution(box)))
		field := ecc.BLS12_381.ScalarField()
		minusOne := new(big.Int).Sub(field, big.NewInt(1))
		cells := len(base.cells)
		bad := []*big.Int{big.NewInt(0), big.NewInt(int64(n + 1)), big.NewInt(255), minusOne}
		parallel(cells, func(k int) {
			for _, value := range bad {
				s := base.clone()
				s.cells[k] = value
				// The cell is no given, so that no other rule sees the change.
				s.clues[k] = big.NewInt(0)
				s.repack()
				refused(t, sys, s, fmt.Sprintf("box %d, cell %d = %v", box, k, value))
			}
		})
	}
}

// Rule: each given is 0 or its cell. Every cell: a given that is another value,
// and a given that is not a byte, with the packed public inputs following it.
func TestEveryGivenThatIsNeitherZeroNorItsCellIsRefused(t *testing.T) {
	for _, box := range boxSides {
		n := box * box
		sys := system(t, box)
		cells := solution(box)
		base := newStatement(box, cells, make([]int, len(cells)))
		parallel(len(cells), func(k int) {
			for name, clue := range map[string]int{
				"another value": cells[k]%n + 1,
				"cell + 256":    cells[k] + 256,
			} {
				s := base.clone()
				s.clues[k] = big.NewInt(int64(clue))
				s.repack() // The public inputs agree with the clues: only this rule fails.
				refused(t, sys, s, fmt.Sprintf("box %d, cell %d, a given that is %s", box, k, name))
			}
		})
	}
}

// Rule: the packed givens equal the public input. Every chunk, every byte of it.
func TestEveryByteOfThePackedGivensIsBoundToThePublicInput(t *testing.T) {
	for _, box := range boxSides {
		sys := system(t, box)
		cells := solution(box)
		base := newStatement(box, cells, cluesOf(cells))
		accepted(t, sys, base, fmt.Sprintf("box %d, base", box))
		parallel(len(cells), func(k int) {
			chunk, byteInChunk := k/31, k%31
			delta := new(big.Int).Lsh(big.NewInt(1), uint(8*byteInChunk))
			// The public input differs from the clues in this byte, up and down.
			for _, sign := range []int64{1, -1} {
				s := base.clone()
				s.givens[chunk] = new(big.Int).Add(s.givens[chunk], new(big.Int).Mul(delta, big.NewInt(sign)))
				if s.givens[chunk].Sign() < 0 {
					s.givens[chunk].Add(s.givens[chunk], ecc.BLS12_381.ScalarField())
				}
				refused(t, sys, s, fmt.Sprintf("box %d, chunk %d, byte %d, sign %d", box, chunk, byteInChunk, sign))
			}
			// The public input stays, the clue changes to another valid one for this cell.
			s := base.clone()
			if base.clues[k].Sign() == 0 {
				s.clues[k] = new(big.Int).Set(base.cells[k])
			} else {
				s.clues[k] = big.NewInt(0)
			}
			refused(t, sys, s, fmt.Sprintf("box %d, cell %d, a clue that the public input does not hold", box, k))
		})
	}
}

// 15.14: every public input is multiplied by itself in a row of its own.
func TestEveryPublicInputHasItsSquareRow(t *testing.T) {
	for _, box := range boxSides {
		sys := system(t, box)
		r1cs, ok := sys.(interface{ GetR1Cs() []constraint.R1C })
		if !ok {
			t.Fatal("the system is not an R1CS")
		}
		inputs := sys.GetNbPublicVariables() - 1
		rows := r1cs.GetR1Cs()
		for input := 1; input <= inputs; input++ {
			found := 0
			for _, row := range rows {
				if len(row.L) == 1 && len(row.R) == 1 &&
					int(row.L[0].VID) == input && row.R[0] == row.L[0] &&
					row.L[0].CID == constraint.CoeffIdOne {
					found++
				}
			}
			if found == 0 {
				t.Errorf("box %d: public input %d has no row in which it is the whole of both factors", box, input)
			}
		}
	}
}

// The compiled system committed beside the proving key is the circuit's.
func TestAFreshCompileEqualsTheCommittedConstraintSystem(t *testing.T) {
	for _, box := range boxSides {
		name := fmt.Sprintf("../keys/%[1]dx%[1]d.r1cs", box*box)
		committed, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		var fresh bytes.Buffer
		if _, err := system(t, box).WriteTo(&fresh); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(fresh.Bytes(), committed) {
			t.Errorf("%s: a fresh compile is %d bytes and differs from the committed %d bytes", name, fresh.Len(), len(committed))
		}
	}
}

// The committed constraint system refuses the same witnesses as a fresh one:
// the file the prover reads is checked, not only the compiler.
func TestTheCommittedConstraintSystemRefusesAWrongSolution(t *testing.T) {
	for _, box := range boxSides {
		name := fmt.Sprintf("../keys/%[1]dx%[1]d.r1cs", box*box)
		file, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		committed := new(csbls.R1CS)
		if _, err := committed.ReadFrom(bytes.NewReader(file)); err != nil {
			t.Fatal(err)
		}
		cells := solution(box)
		good := newStatement(box, cells, cluesOf(cells))
		accepted(t, committed, good, fmt.Sprintf("%s, honest", name))
		rng := rand.New(rand.NewPCG(1, uint64(box)))
		for range 20 {
			s := good.clone()
			// Two cells that see each other become equal.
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
