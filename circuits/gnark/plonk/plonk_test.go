package plonk_test

// Tests of the prover and of the key converter of the fourth scheme (spec 15.16):
// the proofs it makes are the program's 624 bytes in the order of 15.16, bound
// to the wallet and the givens, it refuses what is not a solution and what is
// not a board of its size, and the converter refuses every key that the program
// must not be given.

import (
	"bytes"
	cryptorand "crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"os"
	"slices"
	"sync"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fp"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark/backend"
	plonkbls "github.com/consensys/gnark/backend/plonk/bls12-381"
	"github.com/consensys/gnark/backend/witness"
	csbls "github.com/consensys/gnark/constraint/bls12-381"
	"github.com/consensys/gnark/logger"

	scheme "sudoku-bounty/circuits/gnark/plonk"
	"sudoku-bounty/circuits/gnark/prover"
)

func init() { logger.Disable() }

const marker = "sudoku-bounty/unaudited-verifier/v1"

var boxSides = []int{2, 3}

func name(box int) string { return fmt.Sprintf("%[1]dx%[1]d", box*box) }

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

func solution(box int) []byte {
	n := box * box
	cells := make([]byte, n*n)
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			cells[r*n+c] = byte((box*(r%box)+r/box+c)%n + 1)
		}
	}
	return cells
}

// givensOf leaves every third cell filled, as the program's fixtures do.
func givensOf(cells []byte) []byte {
	out := make([]byte, len(cells))
	for i := range cells {
		if i%3 == 0 {
			out[i] = cells[i]
		}
	}
	return out
}

func walletOf(seed byte) []byte {
	w := make([]byte, 32)
	for i := range w {
		w[i] = seed + byte(i*5)
	}
	return w
}

// publicInputs is spec 15.3 again: chunks of 31 bytes, each a little-endian number.
func publicInputs(wallet, givens []byte) fr.Vector {
	var out fr.Vector
	for _, bytesIn := range [][]byte{wallet, givens} {
		for start := 0; start < len(bytesIn); start += 31 {
			end := min(start+31, len(bytesIn))
			value := new(big.Int)
			for k := end - 1; k >= start; k-- {
				value.Lsh(value, 8)
				value.Or(value, big.NewInt(int64(bytesIn[k])))
			}
			var e fr.Element
			e.SetBigInt(value)
			out = append(out, e)
		}
	}
	return out
}

var (
	files   = map[string][]byte{}
	filesMu sync.Mutex
)

// file reads a committed file once.
func file(t testing.TB, path string) []byte {
	t.Helper()
	filesMu.Lock()
	defer filesMu.Unlock()
	if b, ok := files[path]; ok {
		return b
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	files[path] = b
	return b
}

func keyFile(t testing.TB, box int) []byte { return file(t, "../keys/plonk/"+name(box)+".pk") }
func systemFile(t testing.TB, box int) []byte {
	return file(t, "../keys/plonk/"+name(box)+".scs")
}
func programKey(t testing.TB, box int) []byte {
	return file(t, "../../../program/src/admission/proof/keys/plonk/"+name(box)+".vk")
}

var proversCache = map[int]*scheme.Prover{}

func proverFor(t testing.TB, box int) *scheme.Prover {
	t.Helper()
	if p, ok := proversCache[box]; ok {
		return p
	}
	p, err := scheme.New(keyFile(t, box), systemFile(t, box))
	if err != nil {
		t.Fatal(err)
	}
	proversCache[box] = p
	return p
}

// provingKey reads a fresh copy of the committed proving key.
func provingKey(t testing.TB, box int) *plonkbls.ProvingKey {
	t.Helper()
	key := new(plonkbls.ProvingKey)
	if _, err := key.UnsafeReadFrom(bytes.NewReader(keyFile(t, box))); err != nil {
		t.Fatal(err)
	}
	return key
}

func system(t testing.TB, box int) *csbls.SparseR1CS {
	t.Helper()
	system := new(csbls.SparseR1CS)
	if _, err := system.ReadFrom(bytes.NewReader(systemFile(t, box))); err != nil {
		t.Fatal(err)
	}
	return system
}

// made is a proof as gnark's own object, with what it was made for.
type made struct {
	proof  *plonkbls.Proof
	public fr.Vector
	key    *plonkbls.ProvingKey
}

var madeCache = map[string]*made{}

// proofFor makes a proof with gnark's prover directly, so that the object
// is there to compare with the bytes the module writes.
func proofFor(t testing.TB, box int, seed byte) *made {
	t.Helper()
	id := fmt.Sprintf("%d/%d", box, seed)
	if m, ok := madeCache[id]; ok {
		return m
	}
	cells := solution(box)
	givens := givensOf(cells)
	wallet := walletOf(seed)
	public, secret := prover.Witness(givens, cells, wallet)
	full, err := witness.New(ecc.BLS12_381.ScalarField())
	if err != nil {
		t.Fatal(err)
	}
	values := make(chan any)
	go func() {
		defer close(values)
		for _, v := range slices.Concat(public, secret) {
			values <- v
		}
	}()
	if err := full.Fill(len(public), len(secret), values); err != nil {
		t.Fatal(err)
	}
	key := provingKey(t, box)
	proof, err := plonkbls.Prove(system(t, box), key, full)
	if err != nil {
		t.Fatal(err)
	}
	m := &made{proof, publicInputs(wallet, givens), key}
	madeCache[id] = m
	return m
}

func (m *made) verifies(public fr.Vector) bool {
	return plonkbls.Verify(m.proof, m.key.Vk, public) == nil
}

// ---------------------------------------------------------------------------
// The proof's bytes
// ---------------------------------------------------------------------------

func TestProofBytesAreTheOrderOfTheSpecElementByElement(t *testing.T) {
	for _, box := range boxSides {
		m := proofFor(t, box, 1)
		if !m.verifies(m.public) {
			t.Fatalf("%s: gnark refuses its own proof", name(box))
		}
		out, err := scheme.ProofBytes(m.proof)
		if err != nil {
			t.Fatal(err)
		}
		if len(out) != scheme.ProofLen || scheme.ProofLen != 624 {
			t.Fatalf("%s: %d bytes, ProofLen %d, spec 15.16 says 624", name(box), len(out), scheme.ProofLen)
		}
		p := m.proof
		points := []*bls12381.G1Affine{
			&p.LRO[0], &p.LRO[1], &p.LRO[2], &p.Z, &p.H[0], &p.H[1], &p.H[2],
			&p.BatchedProof.H, &p.ZShiftedOpening.H,
		}
		for i, point := range points {
			want := point.Bytes()
			if !bytes.Equal(out[48*i:48*(i+1)], want[:]) {
				t.Errorf("%s: point %d is not %v compressed", name(box), i, []string{"L", "R", "O", "Z", "H0", "H1", "H2", "W", "W'"}[i])
			}
		}
		claimed := p.BatchedProof.ClaimedValues
		values := []fr.Element{claimed[1], claimed[2], claimed[3], claimed[4], claimed[5], p.ZShiftedOpening.ClaimedValue}
		for i, value := range values {
			want := value.Bytes()
			at := 9*48 + 32*i
			if !bytes.Equal(out[at:at+32], want[:]) {
				t.Errorf("%s: value %d is not %v big-endian", name(box), i, []string{"l", "r", "o", "s1", "s2", "zw"}[i])
			}
		}
		// The linearised value is left out: it is not among the bytes.
		lin := claimed[0].Bytes()
		if bytes.Contains(out, lin[:]) {
			t.Errorf("%s: the linearised value is in the proof", name(box))
		}
	}
}

func TestProofBytesRefusesAProofOfAnotherShape(t *testing.T) {
	m := proofFor(t, 2, 1)
	fresh := func() *plonkbls.Proof {
		c := *m.proof
		c.BatchedProof.ClaimedValues = slices.Clone(m.proof.BatchedProof.ClaimedValues)
		return &c
	}
	refuse := func(what string, p *plonkbls.Proof) {
		t.Helper()
		out, err := scheme.ProofBytes(p)
		if !errors.Is(err, scheme.ErrProof) || out != nil {
			t.Errorf("%s: got %v and %d bytes, want ErrProof and none", what, err, len(out))
		}
	}
	if _, err := scheme.ProofBytes(fresh()); err != nil {
		t.Fatalf("the unchanged proof is refused: %v", err)
	}
	p := fresh()
	p.Bsb22Commitments = []bls12381.G1Affine{{}}
	refuse("a commitment", p)
	p = fresh()
	p.BatchedProof.ClaimedValues = append(p.BatchedProof.ClaimedValues, fr.Element{})
	refuse("seven claimed values", p)
	p = fresh()
	p.BatchedProof.ClaimedValues = p.BatchedProof.ClaimedValues[:5]
	refuse("five claimed values", p)
	p = fresh()
	p.BatchedProof.ClaimedValues = nil
	refuse("no claimed values", p)
	// A commitment and the right number of values: the commitment alone refuses.
	p = fresh()
	p.Bsb22Commitments = []bls12381.G1Affine{{}}
	p.BatchedProof.ClaimedValues = append(p.BatchedProof.ClaimedValues, fr.Element{})
	refuse("a commitment and seven values", p)
}

// ---------------------------------------------------------------------------
// The module's proofs
// ---------------------------------------------------------------------------

func TestTheProverMakesTheProgramsEncoding(t *testing.T) {
	for _, box := range boxSides {
		cells := solution(box)
		out, err := proverFor(t, box).Prove(givensOf(cells), cells, walletOf(1))
		if err != nil {
			t.Fatal(err)
		}
		if len(out) != 624 {
			t.Fatalf("%s: %d bytes", name(box), len(out))
		}
		// Nine points, each compressed, read back, on the curve, in the subgroup,
		// and not at infinity.
		for i := 0; i < 9; i++ {
			var p bls12381.G1Affine
			if read, err := p.SetBytes(out[48*i : 48*(i+1)]); err != nil || read != 48 {
				t.Fatalf("%s: point %d: %v", name(box), i, err)
			}
			if !p.IsInSubGroup() || p.IsInfinity() {
				t.Errorf("%s: point %d is at infinity or outside the subgroup", name(box), i)
			}
			if out[48*i]&0x80 == 0 {
				t.Errorf("%s: point %d has no compression flag", name(box), i)
			}
		}
		// Six values, each below the prime.
		for i := 0; i < 6; i++ {
			at := 9*48 + 32*i
			value := new(big.Int).SetBytes(out[at : at+32])
			if value.Cmp(fr.Modulus()) >= 0 {
				t.Errorf("%s: value %d is not below the prime", name(box), i)
			}
		}
	}
}

func TestTwoProofsOfOneStatementDiffer(t *testing.T) {
	cells := solution(2)
	p := proverFor(t, 2)
	a, err := p.Prove(givensOf(cells), cells, walletOf(1))
	if err != nil {
		t.Fatal(err)
	}
	b, err := p.Prove(givensOf(cells), cells, walletOf(1))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(a, b) {
		t.Error("two proofs of one statement are the same bytes: the randomness is not fresh")
	}
}

// A proof is bound to the wallet and to the givens, byte by byte.
func TestAProofIsBoundToEveryByteOfTheWalletAndOfTheGivens(t *testing.T) {
	for _, box := range boxSides {
		m := proofFor(t, box, 1)
		cells := solution(box)
		wallet, givens := walletOf(1), givensOf(cells)
		if !m.verifies(publicInputs(wallet, givens)) {
			t.Fatalf("%s: the proof does not verify for its own statement", name(box))
		}
		for i := range wallet {
			changed := slices.Clone(wallet)
			changed[i] ^= 1
			if m.verifies(publicInputs(changed, givens)) {
				t.Errorf("%s: the proof verifies for a wallet that differs in byte %d", name(box), i)
			}
		}
		for i := range givens {
			changed := slices.Clone(givens)
			if changed[i] == 0 {
				changed[i] = cells[i]
			} else {
				changed[i] = 0
			}
			if m.verifies(publicInputs(wallet, changed)) {
				t.Errorf("%s: the proof verifies for givens that differ in cell %d", name(box), i)
			}
		}
	}
}

func TestAProofVerifiesUnderNoOtherKey(t *testing.T) {
	small, large := proofFor(t, 2, 1), proofFor(t, 3, 1)
	if plonkbls.Verify(small.proof, large.key.Vk, small.public) == nil {
		t.Error("a 4x4 proof verifies under the 9x9 key")
	}
	if plonkbls.Verify(large.proof, small.key.Vk, large.public) == nil {
		t.Error("a 9x9 proof verifies under the 4x4 key")
	}
}

// ---------------------------------------------------------------------------
// The prover's errors
// ---------------------------------------------------------------------------

func TestTheProverRefusesWhatIsNotASolution(t *testing.T) {
	for _, box := range boxSides {
		n := box * box
		p := proverFor(t, box)
		good := solution(box)
		givens := givensOf(good)
		wallet := walletOf(1)

		type mutation struct {
			name   string
			change func(solution, givens []byte)
		}
		mutations := []mutation{
			{"cell 1 is 0", func(s, g []byte) { s[1], g[1] = 0, 0 }},
			{"cell 1 is n+1", func(s, g []byte) { s[1], g[1] = byte(n+1), 0 }},
			{"cell 1 is 255", func(s, g []byte) { s[1], g[1] = 255, 0 }},
			{"a repeat in a row", func(s, g []byte) { s[1], g[1] = s[2], 0 }},
			{"a repeat in a column", func(s, g []byte) { s[n+1], g[n+1] = s[1], 0 }},
			// Cells 0 and n+1 share a box and neither a row nor a column.
			{"a repeat in a box", func(s, g []byte) { s[n+1], g[n+1] = s[0], 0 }},
			{"a given that the solution does not keep", func(s, g []byte) { g[0] = s[0]%byte(n) + 1 }},
			{"a given that is not a byte of the cell", func(s, g []byte) { g[3] = 200 }},
		}
		for _, m := range mutations {
			s := slices.Clone(good)
			g := slices.Clone(givens)
			m.change(s, g)
			proof, err := p.Prove(g, s, wallet)
			if !errors.Is(err, prover.ErrSolution) {
				t.Errorf("box %d, %s: error %v, want ErrSolution", box, m.name, err)
			}
			if proof != nil {
				t.Errorf("box %d, %s: a proof is returned with the error", box, m.name)
			}
		}
	}
}

func TestTheProverRefusesAStatementOfTheWrongShape(t *testing.T) {
	p := proverFor(t, 2)
	s := solution(2)
	g := givensOf(s)
	other := solution(3)
	cases := []struct {
		name                     string
		givens, solution, wallet []byte
	}{
		{"a wallet of 31 bytes", g, s, walletOf(1)[:31]},
		{"a wallet of 33 bytes", g, s, append(walletOf(1), 0)},
		{"no wallet", g, s, nil},
		{"givens shorter than the solution", g[:15], s, walletOf(1)},
		{"a solution shorter than the givens", g, s[:15], walletOf(1)},
		{"givens one cell short and the solution one cell long", g[:15], append(slices.Clone(s), 1), walletOf(1)},
		{"givens one cell long and the solution one cell short", append(slices.Clone(g), 0), s[:15], walletOf(1)},
		{"both one cell short", g[:15], s[:15], walletOf(1)},
		{"both one cell long", append(slices.Clone(g), 0), append(slices.Clone(s), 1), walletOf(1)},
		{"nothing", nil, nil, nil},
		{"a 9x9 board for a 4x4 key", givensOf(other), other, walletOf(1)},
	}
	for _, c := range cases {
		proof, err := p.Prove(c.givens, c.solution, c.wallet)
		if !errors.Is(err, prover.ErrStatement) {
			t.Errorf("%s: error %v, want ErrStatement", c.name, err)
		}
		if proof != nil {
			t.Errorf("%s: a proof is returned with the error", c.name)
		}
	}
	// A 4x4 board for a 9x9 key.
	if _, err := proverFor(t, 3).Prove(g, s, walletOf(1)); !errors.Is(err, prover.ErrStatement) {
		t.Errorf("a 4x4 board for a 9x9 key: error %v, want ErrStatement", err)
	}
}

func TestTheProverRefusesFilesThatAreNotKeys(t *testing.T) {
	key, system := keyFile(t, 2), systemFile(t, 2)
	if _, err := scheme.New(key, system); err != nil {
		t.Fatalf("the committed files are refused: %v", err)
	}
	for _, c := range []struct {
		name        string
		key, system []byte
	}{
		{"an empty key", nil, system},
		{"an empty system", key, nil},
		{"a key cut short", key[:len(key)/2], system},
		{"a system cut short", key, system[:len(system)/2]},
		{"a key of zeros", make([]byte, len(key)), system},
		{"the files swapped", system, key},
	} {
		if p, err := scheme.New(c.key, c.system); err == nil || p != nil {
			t.Errorf("%s: the files are read", c.name)
		}
	}
}

func TestTheProverRefusesAKeyAndASystemOfDifferentBoardSizes(t *testing.T) {
	for _, keyBox := range boxSides {
		if _, err := scheme.New(keyFile(t, keyBox), systemFile(t, keyBox)); err != nil {
			t.Fatalf("%s: its own files are refused: %v", name(keyBox), err)
		}
		for _, systemBox := range boxSides {
			if systemBox == keyBox {
				continue
			}
			p, err := scheme.New(keyFile(t, keyBox), systemFile(t, systemBox))
			if !errors.Is(err, prover.ErrFiles) || p != nil {
				t.Errorf("the key of %s with the system of %s: got %v, want ErrFiles",
					name(keyBox), name(systemBox), err)
			}
		}
	}
}

// ---------------------------------------------------------------------------
// The key converter
// ---------------------------------------------------------------------------

func TestTheConverterWritesTheCommittedKeys(t *testing.T) {
	for _, box := range boxSides {
		file := programKey(t, box)
		if !bytes.HasPrefix(file, []byte(marker)) {
			t.Fatalf("%s: the key file does not start with the marker", name(box))
		}
		out, err := scheme.VerifyingKeyBytes(box, provingKey(t, box).Vk)
		if err != nil {
			t.Fatalf("%s: %v", name(box), err)
		}
		if len(out) != 8*96+192+3*32 {
			t.Errorf("%s: %d bytes", name(box), len(out))
		}
		if !bytes.Equal(out, file[len(marker):]) {
			t.Errorf("%s: the converter does not write the committed key", name(box))
		}
	}
}

type slot struct {
	name     string
	g1       func(*plonkbls.VerifyingKey) *bls12381.G1Affine
	g2       func(*plonkbls.VerifyingKey) *bls12381.G2Affine
	selector bool
}

func slots() []slot {
	return []slot{
		{name: "S1", g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.S[0] }},
		{name: "S2", g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.S[1] }},
		{name: "S3", g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.S[2] }},
		{name: "Ql", selector: true, g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.Ql }},
		{name: "Qr", selector: true, g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.Qr }},
		{name: "Qm", selector: true, g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.Qm }},
		{name: "Qo", selector: true, g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.Qo }},
		{name: "Qk", selector: true, g1: func(v *plonkbls.VerifyingKey) *bls12381.G1Affine { return &v.Qk }},
		{name: "the secret", g2: func(v *plonkbls.VerifyingKey) *bls12381.G2Affine { return &v.Kzg.G2[1] }},
	}
}

// onCurveOutsideSubgroupG1 finds a point of E(Fp) that is not in the subgroup.
func onCurveOutsideSubgroupG1(t testing.TB) bls12381.G1Affine {
	t.Helper()
	var four fp.Element
	four.SetUint64(4)
	for x := uint64(1); x < 1000; x++ {
		var p bls12381.G1Affine
		p.X.SetUint64(x)
		var rhs fp.Element
		rhs.Square(&p.X).Mul(&rhs, &p.X).Add(&rhs, &four)
		if p.Y.Sqrt(&rhs) == nil {
			continue
		}
		if p.IsOnCurve() && !p.IsInSubGroup() {
			return p
		}
	}
	t.Fatal("no point outside the subgroup found")
	return bls12381.G1Affine{}
}

func onCurveOutsideSubgroupG2(t testing.TB) bls12381.G2Affine {
	t.Helper()
	_, g, _, _ := bls12381.Generators()
	b := g.Y
	b.Square(&b)
	cube := g.X
	cube.Square(&cube).Mul(&cube, &g.X)
	b.Sub(&b, &cube)
	for x := uint64(1); x < 1000; x++ {
		var p bls12381.G2Affine
		p.X.A0.SetUint64(x)
		rhs := p.X
		rhs.Square(&rhs).Mul(&rhs, &p.X).Add(&rhs, &b)
		if rhs.Legendre() != 1 {
			continue
		}
		p.Y.Sqrt(&rhs)
		if p.IsOnCurve() && !p.IsInSubGroup() {
			return p
		}
	}
	t.Fatal("no G2 point outside the subgroup found")
	return bls12381.G2Affine{}
}

func TestTheConverterRefusesEveryKeyThatTheProgramMustNotBeGiven(t *testing.T) {
	g1Bad := onCurveOutsideSubgroupG1(t)
	g2Bad := onCurveOutsideSubgroupG2(t)
	if !g1Bad.IsOnCurve() || g1Bad.IsInSubGroup() || !g2Bad.IsOnCurve() || g2Bad.IsInSubGroup() {
		t.Fatal("the test points are not on the curve and outside the subgroup")
	}
	_, _, g1, g2 := bls12381.Generators()
	var g1Other bls12381.G1Affine
	g1Other.Double(&g1)
	var g2Other bls12381.G2Affine
	g2Other.Double(&g2)

	for _, box := range boxSides {
		fresh := func() *plonkbls.VerifyingKey { return provingKey(t, box).Vk }
		refuse := func(what string, vk *plonkbls.VerifyingKey, boxSide int) {
			t.Helper()
			out, err := scheme.VerifyingKeyBytes(boxSide, vk)
			if !errors.Is(err, prover.ErrKey) {
				t.Errorf("%s, %s: error %v, want ErrKey", name(box), what, err)
			}
			if out != nil {
				t.Errorf("%s, %s: bytes are returned with the error", name(box), what)
			}
		}
		accept := func(what string, vk *plonkbls.VerifyingKey) {
			t.Helper()
			if _, err := scheme.VerifyingKeyBytes(box, vk); err != nil {
				t.Errorf("%s, %s: refused: %v", name(box), what, err)
			}
		}

		// The number of public inputs of another board size.
		for _, other := range []int{2, 3, 4} {
			if other != box {
				refuse(fmt.Sprintf("a key for the %s board", name(other)), fresh(), other)
			}
		}
		vk := fresh()
		vk.NbPublicVariables++
		refuse("one public input too many", vk, box)
		vk = fresh()
		vk.NbPublicVariables--
		refuse("one public input too few", vk, box)
		vk = fresh()
		vk.NbPublicVariables = 0
		refuse("no public inputs", vk, box)

		// A commitment, in either of the two places that name one.
		vk = fresh()
		vk.Qcp = []bls12381.G1Affine{g1}
		refuse("a commitment point", vk, box)
		vk = fresh()
		vk.CommitmentConstraintIndexes = []uint64{1}
		refuse("a committed constraint", vk, box)

		// Generators other than the program's.
		vk = fresh()
		vk.Kzg.G1 = g1Other
		refuse("another generator in G1", vk, box)
		vk = fresh()
		vk.Kzg.G2[0] = g2Other
		refuse("another generator in G2", vk, box)
		vk = fresh()
		vk.Kzg.G1 = bls12381.G1Affine{}
		refuse("the generator in G1 at infinity", vk, box)

		for _, s := range slots() {
			vk = fresh()
			if s.g1 != nil {
				*s.g1(vk) = bls12381.G1Affine{}
			} else {
				*s.g2(vk) = bls12381.G2Affine{}
			}
			if s.selector {
				// A selector that is zero everywhere commits to infinity (15.16).
				accept(s.name+" at infinity", vk)
			} else {
				refuse(s.name+" at infinity", vk, box)
			}

			vk = fresh()
			if s.g1 != nil {
				p := s.g1(vk)
				p.Y.SetUint64(1)
				p.X.SetUint64(1)
				if p.IsOnCurve() {
					t.Fatal("the off-curve point is on the curve")
				}
			} else {
				p := s.g2(vk)
				p.Y.A0.SetUint64(1)
				p.X.A0.SetUint64(1)
				if p.IsOnCurve() {
					t.Fatal("the off-curve point is on the curve")
				}
			}
			refuse(s.name+" off its curve", vk, box)

			vk = fresh()
			if s.g1 != nil {
				*s.g1(vk) = g1Bad
			} else {
				*s.g2(vk) = g2Bad
			}
			refuse(s.name+" outside its subgroup", vk, box)

			// A point of the group that is not the key's own is written.
			vk = fresh()
			if s.g1 != nil {
				*s.g1(vk) = g1Other
			} else {
				*s.g2(vk) = g2Other
			}
			accept(s.name+" another point of its group", vk)
		}
	}
}

func TestTheConvertersScalarsAreBigEndianInTheOrderOfTheSpec(t *testing.T) {
	for _, box := range boxSides {
		vk := provingKey(t, box).Vk
		out, err := scheme.VerifyingKeyBytes(box, vk)
		if err != nil {
			t.Fatal(err)
		}
		tail := out[8*96+192:]
		for i, want := range []fr.Element{vk.SizeInv, vk.Generator, vk.CosetShift} {
			b := want.Bytes()
			if !bytes.Equal(tail[32*i:32*(i+1)], b[:]) {
				t.Errorf("%s: scalar %d is not %v", name(box), i, []string{"1/n", "omega", "the coset shift"}[i])
			}
		}
		// Points are uncompressed, x then y, with no flag.
		for i, point := range []bls12381.G1Affine{vk.S[0], vk.S[1], vk.S[2], vk.Ql, vk.Qr, vk.Qm, vk.Qo, vk.Qk} {
			raw := point.RawBytes()
			if !bytes.Equal(out[96*i:96*(i+1)], raw[:]) {
				t.Errorf("%s: point %d is not written uncompressed", name(box), i)
			}
		}
		secret := vk.Kzg.G2[1].RawBytes()
		if !bytes.Equal(out[8*96:8*96+192], secret[:]) {
			t.Errorf("%s: the secret is not written uncompressed", name(box))
		}
	}
}

// The domain of a key is the one of the scheme table (spec 15.16): each of its
// three values is broken alone.
func TestTheConverterRefusesADomainThatIsNotTheTables(t *testing.T) {
	for _, box := range boxSides {
		fresh := func() *plonkbls.VerifyingKey { return provingKey(t, box).Vk }
		refuse := func(what string, vk *plonkbls.VerifyingKey) {
			t.Helper()
			out, err := scheme.VerifyingKeyBytes(box, vk)
			if !errors.Is(err, prover.ErrKey) || out != nil {
				t.Errorf("%s, %s: got %v, want ErrKey", name(box), what, err)
			}
		}
		var one fr.Element
		one.SetOne()
		vk := fresh()
		vk.Size *= 2
		refuse("a domain twice the size", vk)
		vk = fresh()
		vk.Size /= 2
		refuse("a domain half the size", vk)
		// Size and 1/n that agree with each other but are not the tables': only
		// the size itself can tell, and it must.
		for _, size := range []uint64{2 * fresh().Size, fresh().Size / 2} {
			vk = fresh()
			vk.Size = size
			vk.SizeInv.SetUint64(size)
			vk.SizeInv.Inverse(&vk.SizeInv)
			refuse("a domain of another size with its own 1/n", vk)
		}
		vk = fresh()
		vk.Size++
		refuse("a domain that is not a power of two", vk)
		vk = fresh()
		vk.SizeInv.Add(&vk.SizeInv, &one)
		refuse("1/n that is not the inverse of n", vk)
		vk = fresh()
		vk.SizeInv.SetZero()
		refuse("1/n zero", vk)
		vk = fresh()
		vk.Generator.Square(&vk.Generator)
		refuse("a generator of half the order", vk)
		vk = fresh()
		vk.Generator.SetOne()
		refuse("a generator of order one", vk)
		vk = fresh()
		vk.Generator.Add(&vk.Generator, &one)
		refuse("a generator of another order", vk)
		// The key of the other board size is not this one's domain.
		other := 5 - box
		if _, err := scheme.VerifyingKeyBytes(other, provingKey(t, box).Vk); !errors.Is(err, prover.ErrKey) {
			t.Errorf("%s read as a key for box %d: %v", name(box), other, err)
		}
	}
}

// countingReader counts the bytes drawn from crypto/rand while it is installed. It
// gives the byte 1 every time, so that no draw is rejected for being above the prime
// and the count of one proof does not change from run to run.
type countingReader struct {
	n int
}

func (c *countingReader) Read(b []byte) (int, error) {
	for i := range b {
		b[i] = 1
	}
	c.n += len(b)
	return len(b), nil
}

// drawn is the number of random bytes that make draws.
func drawn(t testing.TB, make func()) int {
	t.Helper()
	counter := &countingReader{}
	original := cryptorand.Reader
	cryptorand.Reader = counter
	defer func() { cryptorand.Reader = original }()
	make()
	return counter.n
}

// Spec 15.16 "Prover": the prover is called with WithStatisticalZeroKnowledge,
// which blinds the three parts of the quotient. The option makes gnark draw more
// randomness than it does by default, so the module's prover must draw as much as
// gnark's with the option and more than gnark's without it.
func TestTheProverBlindsTheQuotientWithTheStatisticalOption(t *testing.T) {
	const box = 2
	cells := solution(box)
	givens := givensOf(cells)
	wallet := walletOf(1)
	public, secret := prover.Witness(givens, cells, wallet)
	full, err := witness.New(ecc.BLS12_381.ScalarField())
	if err != nil {
		t.Fatal(err)
	}
	values := make(chan any)
	go func() {
		defer close(values)
		for _, v := range slices.Concat(public, secret) {
			values <- v
		}
	}()
	if err := full.Fill(len(public), len(secret), values); err != nil {
		t.Fatal(err)
	}
	prove := func(options ...backend.ProverOption) func() {
		return func() {
			if _, err := plonkbls.Prove(system(t, box), provingKey(t, box), full, options...); err != nil {
				t.Fatal(err)
			}
		}
	}
	without := drawn(t, prove())
	with := drawn(t, prove(backend.WithStatisticalZeroKnowledge()))
	again := drawn(t, prove(backend.WithStatisticalZeroKnowledge()))
	if with != again || with <= without {
		t.Fatalf("the option should draw a stable, larger amount: without %d, with %d and %d", without, with, again)
	}
	module := drawn(t, func() {
		if _, err := proverFor(t, box).Prove(givens, cells, wallet); err != nil {
			t.Fatal(err)
		}
	})
	if module != with {
		t.Fatalf("the prover drew %d bytes: gnark with the option draws %d, without %d", module, with, without)
	}
}
