package prover_test

// Tests of the prover and of the key converter of the second scheme (spec 11,
// 15.11, 15.12, 15.14): the proofs it makes verify under the committed
// verifying keys and under nothing else, it refuses what is not a solution and
// what is not a board of its size, and the converter refuses every key that the
// program must not be given.

import (
	"bytes"
	"errors"
	"fmt"
	"math/big"
	"os"
	"testing"

	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fp"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr/pedersen"
	groth16 "github.com/consensys/gnark/backend/groth16/bls12-381"

	"github.com/consensys/gnark/logger"

	"sudoku-bounty/circuits/gnark/prover"
)

func init() { logger.Disable() }

const marker = "sudoku-bounty/insecure-test-setup/v1"

var boxSides = []int{2, 3, 4}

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

var proversCache = map[int]*prover.Prover{}

func proverFor(t testing.TB, box int) *prover.Prover {
	t.Helper()
	if p, ok := proversCache[box]; ok {
		return p
	}
	key, err := os.ReadFile("../keys/" + name(box) + ".pk")
	if err != nil {
		t.Fatal(err)
	}
	system, err := os.ReadFile("../keys/" + name(box) + ".r1cs")
	if err != nil {
		t.Fatal(err)
	}
	p, err := prover.New(key, system)
	if err != nil {
		t.Fatal(err)
	}
	proversCache[box] = p
	return p
}

func vkFile(t testing.TB, path string) []byte {
	t.Helper()
	file, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func programKeyPath(scheme string, box int) string {
	dir := "../../../program/src/admission/proof/keys/"
	if scheme != "" {
		dir += scheme + "/"
	}
	return dir + name(box) + ".vk"
}

// readKey reads a key file of the program (spec 15.11) into gnark's key, the
// points it negates negated back.
func readKey(t testing.TB, file []byte) *groth16.VerifyingKey {
	t.Helper()
	if !bytes.HasPrefix(file, []byte(marker)) {
		t.Fatal("the key file does not start with the marker")
	}
	body := file[len(marker):]
	vk := new(groth16.VerifyingKey)
	var g1 = func(p *bls12381.G1Affine) {
		if _, err := p.SetBytes(body[:96]); err != nil {
			t.Fatal(err)
		}
		body = body[96:]
	}
	var g2 = func(p *bls12381.G2Affine) {
		if _, err := p.SetBytes(body[:192]); err != nil {
			t.Fatal(err)
		}
		body = body[192:]
	}
	g1(&vk.G1.Alpha)
	vk.G1.Alpha.Neg(&vk.G1.Alpha)
	g2(&vk.G2.Beta)
	g2(&vk.G2.Gamma)
	vk.G2.Gamma.Neg(&vk.G2.Gamma)
	g2(&vk.G2.Delta)
	vk.G2.Delta.Neg(&vk.G2.Delta)
	for len(body) > 0 {
		var k bls12381.G1Affine
		g1(&k)
		vk.G1.K = append(vk.G1.K, k)
	}
	if err := vk.Precompute(); err != nil {
		t.Fatal(err)
	}
	return vk
}

func parseProof(proof []byte) (*groth16.Proof, error) {
	if len(proof) != prover.ProofLen {
		return nil, fmt.Errorf("a proof of %d bytes", len(proof))
	}
	p := new(groth16.Proof)
	if _, err := p.Ar.SetBytes(proof[:48]); err != nil {
		return nil, err
	}
	if _, err := p.Bs.SetBytes(proof[48:144]); err != nil {
		return nil, err
	}
	if _, err := p.Krs.SetBytes(proof[144:]); err != nil {
		return nil, err
	}
	return p, nil
}

func verifies(t testing.TB, vk *groth16.VerifyingKey, proof []byte, public fr.Vector) bool {
	t.Helper()
	p, err := parseProof(proof)
	if err != nil {
		return false
	}
	return groth16.Verify(p, vk, public) == nil
}

type made struct {
	givens, solution, wallet, proof []byte
}

var madeCache = map[int]*made{}

func proofFor(t testing.TB, box int) *made {
	t.Helper()
	if m, ok := madeCache[box]; ok {
		return m
	}
	s := solution(box)
	m := &made{givens: givensOf(s), solution: s, wallet: walletOf(byte(box))}
	proof, err := proverFor(t, box).Prove(m.givens, m.solution, m.wallet)
	if err != nil {
		t.Fatalf("box %d: an honest statement is refused: %v", box, err)
	}
	m.proof = proof
	madeCache[box] = m
	return m
}

// ---------------------------------------------------------------------------
// Keys and proofs
// ---------------------------------------------------------------------------

func TestEveryVerifyingKeyBelongsToItsProvingKey(t *testing.T) {
	for _, box := range boxSides {
		m := proofFor(t, box)
		file := vkFile(t, programKeyPath("gnark", box))
		wantLen := len(marker) + 96 + 3*192 + 96*(len(publicInputs(m.wallet, m.givens))+1)
		if len(file) != wantLen {
			t.Errorf("%s: the key file has %d bytes, spec 15.11 gives %d", name(box), len(file), wantLen)
		}
		vk := readKey(t, file)
		public := publicInputs(m.wallet, m.givens)
		if !verifies(t, vk, m.proof, public) {
			t.Errorf("%s: a proof made with the proving key does not verify under the committed verifying key", name(box))
		}
	}
}

func TestAProofVerifiesUnderNoOtherKey(t *testing.T) {
	for _, box := range boxSides {
		m := proofFor(t, box)
		public := publicInputs(m.wallet, m.givens)
		for _, scheme := range []string{"", "circom"} {
			vk := readKey(t, vkFile(t, programKeyPath(scheme, box)))
			if verifies(t, vk, m.proof, public) {
				t.Errorf("%s: the proof verifies under the key of scheme dir %q", name(box), scheme)
			}
		}
		for _, other := range boxSides {
			if other == box {
				continue
			}
			vk := readKey(t, vkFile(t, programKeyPath("gnark", other)))
			if verifies(t, vk, m.proof, public) {
				t.Errorf("%s: the proof verifies under the %s key", name(box), name(other))
			}
		}
	}
}

// Spec 15.3: a proof made for one wallet fails for any other, and a proof made
// for one set of givens fails for any other: here, a change in any one byte.
func TestAProofIsBoundToEveryByteOfTheWalletAndOfTheGivens(t *testing.T) {
	for _, box := range boxSides {
		m := proofFor(t, box)
		vk := readKey(t, vkFile(t, programKeyPath("gnark", box)))
		if !verifies(t, vk, m.proof, publicInputs(m.wallet, m.givens)) {
			t.Fatalf("%s: the honest proof does not verify", name(box))
		}
		walletBytes := make([]int, 32)
		for i := range walletBytes {
			walletBytes[i] = i
		}
		givenBytes := make([]int, len(m.givens))
		for i := range givenBytes {
			givenBytes[i] = i
		}
		if box != 2 {
			// The ends of every chunk of 31 bytes and the 32nd byte of the wallet.
			walletBytes = []int{0, 1, 29, 30, 31}
			givenBytes = givenBytes[:0]
			for _, i := range []int{0, 1, 30, 31, 32, 61, 62, 63, len(m.givens) - 1} {
				if i < len(m.givens) {
					givenBytes = append(givenBytes, i)
				}
			}
		}
		for _, i := range walletBytes {
			wallet := append([]byte(nil), m.wallet...)
			wallet[i] ^= 1
			if verifies(t, vk, m.proof, publicInputs(wallet, m.givens)) {
				t.Errorf("%s: the proof verifies for a wallet that differs in byte %d", name(box), i)
			}
		}
		for _, i := range givenBytes {
			givens := append([]byte(nil), m.givens...)
			givens[i] ^= 1
			if verifies(t, vk, m.proof, publicInputs(m.wallet, givens)) {
				t.Errorf("%s: the proof verifies for givens that differ in cell %d", name(box), i)
			}
		}
	}
}

func TestAProofIsTheProgramsEncoding(t *testing.T) {
	box := 2
	vk := readKey(t, vkFile(t, programKeyPath("gnark", box)))
	p := proverFor(t, box)
	s := solution(box)
	givens, wallet := givensOf(s), walletOf(9)
	public := publicInputs(wallet, givens)
	var seen [3][2]bool
	for attempt := 0; attempt < 60 && !(seen[0][0] && seen[0][1] && seen[1][0] && seen[1][1] && seen[2][0] && seen[2][1]); attempt++ {
		proof, err := p.Prove(givens, s, wallet)
		if err != nil {
			t.Fatal(err)
		}
		if len(proof) != 192 {
			t.Fatalf("a proof has %d bytes", len(proof))
		}
		// Compressed, never infinity, in each of A (48 bytes), B (96) and C (48).
		for k, at := range []int{0, 48, 144} {
			flags := proof[at] & 0xE0
			if flags&0x80 == 0 || flags&0x40 != 0 {
				t.Fatalf("point %d: flags %#x are not a compressed finite point", k, flags)
			}
			if flags&0x20 != 0 {
				seen[k][1] = true
			} else {
				seen[k][0] = true
			}
		}
		if !verifies(t, vk, proof, public) {
			t.Fatal("a proof of the committed 4x4 key does not verify")
		}
		// The other sign of A, B or C is another point: the proof no longer holds.
		for _, at := range []int{0, 48, 144} {
			flipped := append([]byte(nil), proof...)
			flipped[at] ^= 0x20
			if verifies(t, vk, flipped, public) {
				t.Fatalf("a proof with the sign of the point at %d flipped verifies", at)
			}
		}
		// The compression flag cleared: the point is not read.
		for _, at := range []int{0, 48, 144} {
			flat := append([]byte(nil), proof...)
			flat[at] &^= 0x80
			if _, err := parseProof(flat); err == nil {
				t.Fatalf("a proof without the compression flag at %d is read", at)
			}
		}
	}
	for k, name := range []string{"A", "B", "C"} {
		if !seen[k][0] || !seen[k][1] {
			t.Errorf("point %s: both signs of y were not seen in 60 proofs: %v", name, seen[k])
		}
	}
}

func TestTwoProofsOfOneStatementDiffer(t *testing.T) {
	// gnark draws fresh randomness for each proof (spec 15.14).
	p := proverFor(t, 2)
	s := solution(2)
	a, err := p.Prove(givensOf(s), s, walletOf(1))
	if err != nil {
		t.Fatal(err)
	}
	b, err := p.Prove(givensOf(s), s, walletOf(1))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(a, b) {
		t.Fatal("two proofs of one statement are equal: the randomness repeats")
	}
}

func TestProofBytesRefusesAProofWithACommitment(t *testing.T) {
	m := proofFor(t, 2)
	proof, err := parseProof(m.proof)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := prover.ProofBytes(proof); err != nil || !bytes.Equal(out, m.proof) {
		t.Fatalf("a proof without commitment does not round-trip: %v", err)
	}
	proof.Commitments = []bls12381.G1Affine{{}}
	if out, err := prover.ProofBytes(proof); err == nil || out != nil {
		t.Fatal("a proof with a commitment is written")
	}
}

// ---------------------------------------------------------------------------
// The prover's errors
// ---------------------------------------------------------------------------

func TestTheProverRefusesWhatIsNotASolution(t *testing.T) {
	for _, box := range []int{2, 3} {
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
			s := append([]byte(nil), good...)
			g := append([]byte(nil), givens...)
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
		// The two lengths add up to the number of secret values of the system.
		{"givens one cell short and the solution one cell long", g[:15], append(append([]byte(nil), s...), 1), walletOf(1)},
		{"givens one cell long and the solution one cell short", append(append([]byte(nil), g...), 0), s[:15], walletOf(1)},
		{"both one cell short", g[:15], s[:15], walletOf(1)},
		{"both one cell long", append(append([]byte(nil), g...), 0), append(append([]byte(nil), s...), 1), walletOf(1)},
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
	key, err := os.ReadFile("../keys/4x4.pk")
	if err != nil {
		t.Fatal(err)
	}
	system, err := os.ReadFile("../keys/4x4.r1cs")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := prover.New(key, system); err != nil {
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
		if p, err := prover.New(c.key, c.system); err == nil || p != nil {
			t.Errorf("%s: the files are read", c.name)
		}
	}
}

func TestTheProverRefusesAKeyAndASystemOfDifferentBoardSizes(t *testing.T) {
	read := func(box int, extension string) []byte {
		file, err := os.ReadFile("../keys/" + name(box) + "." + extension)
		if err != nil {
			t.Fatal(err)
		}
		return file
	}
	sizes := []int{2, 3, 4}
	for _, keyBox := range sizes {
		// Each size is read with its own system first, which must be accepted.
		if _, err := prover.New(read(keyBox, "pk"), read(keyBox, "r1cs")); err != nil {
			t.Fatalf("%s: its own files are refused: %v", name(keyBox), err)
		}
		for _, systemBox := range sizes {
			if systemBox == keyBox {
				continue
			}
			p, err := prover.New(read(keyBox, "pk"), read(systemBox, "r1cs"))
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

type slot struct {
	name string
	g1   func(*groth16.VerifyingKey) *bls12381.G1Affine
	g2   func(*groth16.VerifyingKey) *bls12381.G2Affine
}

func slots(k int) []slot {
	out := []slot{
		{name: "alpha", g1: func(v *groth16.VerifyingKey) *bls12381.G1Affine { return &v.G1.Alpha }},
		{name: "beta", g2: func(v *groth16.VerifyingKey) *bls12381.G2Affine { return &v.G2.Beta }},
		{name: "gamma", g2: func(v *groth16.VerifyingKey) *bls12381.G2Affine { return &v.G2.Gamma }},
		{name: "delta", g2: func(v *groth16.VerifyingKey) *bls12381.G2Affine { return &v.G2.Delta }},
	}
	for i := 0; i < k; i++ {
		out = append(out, slot{name: fmt.Sprintf("K[%d]", i), g1: func(v *groth16.VerifyingKey) *bls12381.G1Affine { return &v.G1.K[i] }})
	}
	return out
}

// onCurveOutsideSubgroupG1 finds a point of E(Fp) that is not in the subgroup.
func onCurveOutsideSubgroupG1(t testing.TB) bls12381.G1Affine {
	t.Helper()
	g, _, _, _ := bls12381.Generators()
	// y^2 = x^3 + 4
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
			_ = g
			return p
		}
	}
	t.Fatal("no point outside the subgroup found")
	return bls12381.G1Affine{}
}

func onCurveOutsideSubgroupG2(t testing.TB) bls12381.G2Affine {
	t.Helper()
	_, g, _, _ := bls12381.Generators()
	// y^2 = x^3 + b' with b' taken from the generator.
	b := g.Y
	b.Square(&b)
	var cube = g.X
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

func TestTheConverterWritesTheCommittedKeys(t *testing.T) {
	for _, box := range boxSides {
		file := vkFile(t, programKeyPath("gnark", box))
		vk := readKey(t, file)
		out, err := prover.VerifyingKeyBytes(box, vk)
		if err != nil {
			t.Fatalf("%s: %v", name(box), err)
		}
		if !bytes.Equal(out, file[len(marker):]) {
			t.Errorf("%s: the converter does not write the committed key", name(box))
		}
	}
}

func TestTheConverterRefusesEveryKeyThatTheProgramMustNotBeGiven(t *testing.T) {
	g1Bad := onCurveOutsideSubgroupG1(t)
	g2Bad := onCurveOutsideSubgroupG2(t)
	if !g1Bad.IsOnCurve() || g1Bad.IsInSubGroup() || !g2Bad.IsOnCurve() || g2Bad.IsInSubGroup() {
		t.Fatal("the test points are not on the curve and outside the subgroup")
	}
	for _, box := range boxSides {
		file := vkFile(t, programKeyPath("gnark", box))
		fresh := func() *groth16.VerifyingKey { return readKey(t, file) }
		refuse := func(what string, vk *groth16.VerifyingKey, boxSide int) {
			t.Helper()
			out, err := prover.VerifyingKeyBytes(boxSide, vk)
			if !errors.Is(err, prover.ErrKey) {
				t.Errorf("%s, %s: error %v, want ErrKey", name(box), what, err)
			}
			if out != nil {
				t.Errorf("%s, %s: bytes are returned with the error", name(box), what)
			}
		}
		k := len(fresh().G1.K)

		// A key of another size.
		vk := fresh()
		vk.G1.K = vk.G1.K[:k-1]
		refuse("one point too few", vk, box)
		vk = fresh()
		vk.G1.K = append(vk.G1.K, vk.G1.K[0])
		refuse("one point too many", vk, box)
		vk = fresh()
		vk.G1.K = nil
		refuse("no points", vk, box)
		for _, other := range boxSides {
			if other != box {
				refuse(fmt.Sprintf("a key for the %s board", name(other)), fresh(), other)
			}
		}

		// A commitment key, in either of the two places that name one.
		vk = fresh()
		vk.CommitmentKeys = make([]pedersen.VerifyingKey, 1)
		refuse("a commitment key", vk, box)
		vk = fresh()
		vk.PublicAndCommitmentCommitted = [][]int{{1}}
		refuse("a committed public input", vk, box)

		for _, s := range slots(k) {
			vk = fresh()
			if s.g1 != nil {
				*s.g1(vk) = bls12381.G1Affine{}
			} else {
				*s.g2(vk) = bls12381.G2Affine{}
			}
			refuse(s.name+" at infinity", vk, box)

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
		}
	}
}
