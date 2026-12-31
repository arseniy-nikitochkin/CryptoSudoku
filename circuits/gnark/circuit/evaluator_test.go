package circuit_test

// An evaluator of the compiled constraint system, so that a test can ask which
// constraints a witness breaks and not only whether the system is satisfied.
// gnark's solver stops at the first broken constraint; a test of the rule "two
// cells that see each other differ" needs to know that exactly the constraints
// of the conflicting pairs are broken, and no others.

import (
	"fmt"
	"math"
	"math/big"
	"math/rand/v2"
	"testing"

	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark/constraint"
)

type step struct {
	row, wire int
	side      byte // 'l', 'r' or 'o': the factor that holds the wire
}

type evaluator struct {
	rows   []constraint.R1C
	coeffs []fr.Element
	wires  int
	inputs int // the constant, the public inputs and the secret inputs
	steps  []step
}

type r1csSystem interface {
	constraint.ConstraintSystem
	GetR1Cs() []constraint.R1C
	GetNbCoefficients() int
	GetCoefficient(i int) constraint.U64
	GetNbInternalVariables() int
}

func newEvaluator(t testing.TB, sys constraint.ConstraintSystem) *evaluator {
	t.Helper()
	r, ok := sys.(r1csSystem)
	if !ok {
		t.Fatal("the system is not an R1CS")
	}
	e := &evaluator{rows: r.GetR1Cs()}
	for i := 0; i < r.GetNbCoefficients(); i++ {
		raw := r.GetCoefficient(i)
		var c fr.Element
		copy(c[:], raw[:4])
		e.coeffs = append(e.coeffs, c)
	}
	e.inputs = sys.GetNbPublicVariables() + sys.GetNbSecretVariables()
	e.wires = e.inputs + r.GetNbInternalVariables()

	known := make([]bool, e.wires)
	for w := 0; w < e.inputs; w++ {
		known[w] = true
	}
	used := make([]bool, len(e.rows))
	for progress := true; progress; {
		progress = false
		for k, row := range e.rows {
			if used[k] {
				continue
			}
			unknown := map[int]bool{}
			for _, side := range []constraint.LinearExpression{row.L, row.R, row.O} {
				for _, term := range side {
					if w := wireOf(term); !known[w] {
						unknown[w] = true
					}
				}
			}
			if len(unknown) != 1 {
				continue
			}
			var wire int
			for w := range unknown {
				wire = w
			}
			var where []byte
			for side, expr := range map[byte]constraint.LinearExpression{'l': row.L, 'r': row.R, 'o': row.O} {
				for _, term := range expr {
					if wireOf(term) == wire {
						where = append(where, side)
						break
					}
				}
			}
			if len(where) != 1 {
				continue
			}
			e.steps = append(e.steps, step{k, wire, where[0]})
			known[wire], used[k], progress = true, true, true
		}
	}
	for w, k := range known {
		if !k {
			t.Fatalf("wire %d cannot be derived from the inputs", w)
		}
	}
	return e
}

func wireOf(t constraint.Term) int {
	if t.VID == math.MaxUint32 {
		return 0
	}
	return int(t.VID)
}

func (e *evaluator) combine(expr constraint.LinearExpression, wires []fr.Element, skip int) fr.Element {
	var sum, product fr.Element
	for _, term := range expr {
		w := wireOf(term)
		if w == skip {
			continue
		}
		product.Mul(&e.coeffs[term.CID], &wires[w])
		sum.Add(&sum, &product)
	}
	return sum
}

func (e *evaluator) coefficientOf(expr constraint.LinearExpression, wire int) fr.Element {
	var sum fr.Element
	for _, term := range expr {
		if wireOf(term) == wire {
			sum.Add(&sum, &e.coeffs[term.CID])
		}
	}
	return sum
}

// witness derives the internal wires from the inputs: the constant is first.
func (e *evaluator) witness(s *statement) []fr.Element {
	wires := make([]fr.Element, e.wires)
	wires[0].SetOne()
	next := 1
	for _, group := range [][]*big.Int{s.wallet, s.givens, s.cells, s.clues} {
		for _, v := range group {
			wires[next].SetBigInt(v)
			next++
		}
	}
	if next != e.inputs {
		panic(fmt.Sprintf("%d inputs, the system has %d", next, e.inputs))
	}
	for _, st := range e.steps {
		row := e.rows[st.row]
		var value fr.Element
		switch st.side {
		case 'o':
			l, r := e.combine(row.L, wires, -1), e.combine(row.R, wires, -1)
			rest := e.combine(row.O, wires, st.wire)
			coefficient := e.coefficientOf(row.O, st.wire)
			value.Mul(&l, &r).Sub(&value, &rest)
			coefficient.Inverse(&coefficient)
			value.Mul(&value, &coefficient)
		default:
			mine, other := row.L, row.R
			if st.side == 'r' {
				mine, other = row.R, row.L
			}
			factor := e.combine(other, wires, -1)
			if factor.IsZero() {
				break // nothing determines the wire; the row decides
			}
			target := e.combine(row.O, wires, -1)
			factor.Inverse(&factor)
			target.Mul(&target, &factor)
			rest := e.combine(mine, wires, st.wire)
			coefficient := e.coefficientOf(mine, st.wire)
			coefficient.Inverse(&coefficient)
			value.Sub(&target, &rest).Mul(&value, &coefficient)
		}
		wires[st.wire] = value
	}
	return wires
}

// failing lists the rows that the wires do not satisfy.
func (e *evaluator) failing(wires []fr.Element) []int {
	var out []int
	for k, row := range e.rows {
		l, r, o := e.combine(row.L, wires, -1), e.combine(row.R, wires, -1), e.combine(row.O, wires, -1)
		l.Mul(&l, &r)
		if !l.Equal(&o) {
			out = append(out, k)
		}
	}
	return out
}

// pairRows maps each pair of cells to the row that makes them differ: the row
// in which a factor is the difference of exactly two cells.
func (e *evaluator) pairRows(t testing.TB, box int) map[[2]int]int {
	t.Helper()
	cells := box * box * box * box
	base := e.inputs - 2*cells // the first cell wire
	rows := map[[2]int]int{}
	for k, row := range e.rows {
		for _, expr := range []constraint.LinearExpression{row.L, row.R} {
			var found []int
			for _, term := range expr {
				if w := wireOf(term); w >= base && w < base+cells {
					found = append(found, w-base)
				}
			}
			if len(expr) != 2 || len(found) != 2 {
				continue
			}
			pair := [2]int{min(found[0], found[1]), max(found[0], found[1])}
			if _, twice := rows[pair]; twice {
				t.Errorf("pair %v has two rows", pair)
			}
			rows[pair] = k
		}
	}
	return rows
}

// ---------------------------------------------------------------------------
// The pair rule, exactly
// ---------------------------------------------------------------------------

func TestTheEvaluatorAgreesWithGnarksSolver(t *testing.T) {
	for _, box := range boxSides {
		sys := system(t, box)
		e := newEvaluator(t, sys)
		cells := solution(box)
		good := newStatement(box, cells, cluesOf(cells))
		if failed := e.failing(e.witness(good)); len(failed) != 0 {
			t.Fatalf("box %d: the evaluator breaks %d rows of an honest witness", box, len(failed))
		}
		rng := rand.New(rand.NewPCG(7, uint64(box)))
		for range 30 {
			s := newStatement(box, cells, make([]int, len(cells)))
			for range 1 + rng.IntN(4) {
				s.cells[rng.IntN(len(cells))] = big.NewInt(int64(1 + rng.IntN(box*box)))
			}
			failed := e.failing(e.witness(s))
			err := run(sys, s)
			if (len(failed) == 0) != (err == nil) {
				t.Fatalf("box %d: the evaluator breaks %d rows and gnark's solver says %v", box, len(failed), err)
			}
		}
	}
}

// Each pair of cells that see each other has one row, and no other pair has.
func TestExactlyThePairsThatSeeEachOtherHaveARow(t *testing.T) {
	for _, box := range boxSides {
		e := newEvaluator(t, system(t, box))
		rows := e.pairRows(t, box)
		cells := box * box * box * box
		for i := 0; i < cells; i++ {
			for j := i + 1; j < cells; j++ {
				_, has := rows[[2]int{i, j}]
				if has != sees(box, i, j) {
					t.Errorf("box %d, pair (%d, %d): row %v, sees %v", box, i, j, has, sees(box, i, j))
				}
			}
		}
	}
}

// With every cell in 1 to n and no givens, the rows that a grid breaks are the
// rows of the pairs that conflict, by the reference, and no others. For every
// pair, a grid in which that pair is made equal.
func TestAGridBreaksExactlyTheRowsOfItsConflicts(t *testing.T) {
	for _, box := range boxSides {
		stride := 1
		if box == 4 {
			stride = 100
		}
		e := newEvaluator(t, system(t, box))
		rows := e.pairRows(t, box)
		cells := solution(box)
		n := box * box
		total := len(cells)
		check := func(grid []int, what string) {
			s := newStatement(box, grid, make([]int, total))
			got := map[int]bool{}
			for _, k := range e.failing(e.witness(s)) {
				got[k] = true
			}
			want := map[int]bool{}
			for i := 0; i < total; i++ {
				for j := i + 1; j < total; j++ {
					if grid[i] == grid[j] && sees(box, i, j) {
						want[rows[[2]int{i, j}]] = true
					}
				}
			}
			if len(got) != len(want) {
				t.Errorf("box %d, %s: %d rows broken, %d conflicts", box, what, len(got), len(want))
				return
			}
			for k := range want {
				if !got[k] {
					t.Errorf("box %d, %s: the row %d of a conflicting pair is not broken", box, what, k)
				}
			}
		}
		count := 0
		for i := 0; i < total; i++ {
			for j := i + 1; j < total; j++ {
				if (i*total+j)%stride != 0 {
					continue
				}
				grid := append([]int(nil), cells...)
				grid[i] = grid[j] // the pair is equal, and whatever else follows from it
				check(grid, fmt.Sprintf("cell %d set to cell %d", i, j))
				count++
			}
		}
		rng := rand.New(rand.NewPCG(11, uint64(box)))
		for range 40 {
			grid := append([]int(nil), cells...)
			for range 1 + rng.IntN(6) {
				grid[rng.IntN(total)] = 1 + rng.IntN(n)
			}
			check(grid, "a random grid")
		}
		t.Logf("box %d: %d pairs made equal (stride %d), 40 random grids", box, count, stride)
	}
}

// The rows of the pair rule refuse equal cells when gnark's own solver runs.
func TestGnarksSolverRefusesEqualCellsThatSeeEachOther(t *testing.T) {
	for _, box := range boxSides {
		cells := solution(box)
		total := len(cells)
		sys := system(t, box)
		stride := 1 + total*total/4000
		count := 0
		for i := 0; i < total; i++ {
			for j := i + 1; j < total; j++ {
				if (i*total+j)%stride != 0 || !sees(box, i, j) {
					continue
				}
				grid := append([]int(nil), cells...)
				grid[i] = grid[j]
				refused(t, sys, newStatement(box, grid, make([]int, total)), fmt.Sprintf("box %d, pair (%d, %d)", box, i, j))
				count++
			}
		}
		t.Logf("box %d: %d pairs run through gnark's solver", box, count)
	}
}
