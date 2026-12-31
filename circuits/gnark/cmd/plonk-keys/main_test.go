package main

// Tests of the key tool's refusals (spec 15.16, "Key preparation"). The
// ceremony's transcript is 242 MB and is not in the repository, so the checks
// run on a small made-up set: powers of a secret that the test knows. What a
// whole run writes cannot be tested without the transcript.

import (
	"encoding/hex"
	"fmt"
	"math/big"
	"os"
	"strings"
	"testing"

	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/kzg"
)

// madeUp is a set of `size` powers of `secret`, as the ceremony's file writes it.
func madeUp(t testing.TB, size int, secret int64) set {
	t.Helper()
	srs, err := kzg.NewSRS(uint64(size), big.NewInt(secret))
	if err != nil {
		t.Fatal(err)
	}
	var s set
	for i := range srs.Pk.G1 {
		b := srs.Pk.G1[i].Bytes()
		s.PowersOfTau.G1Powers = append(s.PowersOfTau.G1Powers, "0x"+hex.EncodeToString(b[:]))
	}
	for i := range srs.Vk.G2 {
		b := srs.Vk.G2[i].Bytes()
		s.PowersOfTau.G2Powers = append(s.PowersOfTau.G2Powers, "0x"+hex.EncodeToString(b[:]))
	}
	return s
}

func g1Text(p bls12381.G1Affine) string {
	b := p.Bytes()
	return "0x" + hex.EncodeToString(b[:])
}

func g2Text(p bls12381.G2Affine) string {
	b := p.Bytes()
	return "0x" + hex.EncodeToString(b[:])
}

func mustFail(t *testing.T, what string, sets []set, points int, wantText string) {
	t.Helper()
	srs, err := smallestSet(sets, points)
	if err == nil || srs != nil {
		t.Errorf("%s: the set is accepted", what)
		return
	}
	if !strings.Contains(err.Error(), wantText) {
		t.Errorf("%s: the error is %q, want one that says %q", what, err, wantText)
	}
}

func TestAMadeUpSetIsReadAndItsSecretIsTheOnesInG2(t *testing.T) {
	s := madeUp(t, 16, 12345)
	srs, err := smallestSet([]set{s}, 16)
	if err != nil {
		t.Fatal(err)
	}
	if len(srs.Pk.G1) != 16 {
		t.Errorf("%d points read", len(srs.Pk.G1))
	}
	_, _, g1, g2 := bls12381.Generators()
	if !srs.Pk.G1[0].Equal(&g1) || !srs.Vk.G2[0].Equal(&g2) || !srs.Vk.G1.Equal(&g1) {
		t.Error("the set does not start at the generators")
	}
	var secret fr.Element
	secret.SetUint64(12345)
	var want bls12381.G2Affine
	want.ScalarMultiplicationBase(secret.BigInt(new(big.Int)))
	if !srs.Vk.G2[1].Equal(&want) {
		t.Error("the secret in G2 is not the one the set was made from")
	}
	// The check does not depend on its random number.
	for range 5 {
		if _, err := smallestSet([]set{s}, 16); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTheSmallestSetWithEnoughPointsIsTheOneUsed(t *testing.T) {
	small, medium, large := madeUp(t, 5, 11), madeUp(t, 8, 22), madeUp(t, 16, 33)
	sets := []set{large, small, medium}
	secretOf := func(points int) string {
		srs, err := smallestSet(sets, points)
		if err != nil {
			t.Fatalf("%d points: %v", points, err)
		}
		return g2Text(srs.Vk.G2[1])
	}
	// One point fewer than a set has, exactly its size, and one more.
	for _, c := range []struct {
		points int
		want   set
	}{{1, small}, {4, small}, {5, small}, {6, medium}, {8, medium}, {9, large}, {16, large}} {
		if got := secretOf(c.points); got != c.want.PowersOfTau.G2Powers[1] {
			t.Errorf("%d points: another set than the smallest with enough", c.points)
		}
	}
}

func TestNoSetWithEnoughPointsIsRefused(t *testing.T) {
	sets := []set{madeUp(t, 5, 11), madeUp(t, 8, 22)}
	mustFail(t, "nine points from sets of 5 and 8", sets, 9, "no set of the ceremony has 9 points")
	mustFail(t, "no sets at all", nil, 1, "no set of the ceremony has 1 points")
}

func TestASetWithoutASecretInG2IsRefused(t *testing.T) {
	for _, keep := range []int{0, 1} {
		s := madeUp(t, 8, 7)
		s.PowersOfTau.G2Powers = s.PowersOfTau.G2Powers[:keep]
		mustFail(t, "G2 powers cut to fewer than two", []set{s}, 8, "no secret in G2")
	}
}

func TestPointsThatAreNotPowersOfOneSecretAreRefused(t *testing.T) {
	_, _, g1, _ := bls12381.Generators()
	var two bls12381.G1Affine
	two.Double(&g1)
	for i := 1; i < 8; i++ {
		s := madeUp(t, 8, 7)
		s.PowersOfTau.G1Powers[i] = g1Text(two)
		// Point 1 replaced by twice the generator would be a power of the secret
		// 2, but not of the one the G2 side holds.
		mustFail(t, fmt.Sprintf("point %d replaced", i), []set{s}, 8, "not powers of one secret")
	}
	// Two points swapped.
	s := madeUp(t, 8, 7)
	g := s.PowersOfTau.G1Powers
	g[3], g[4] = g[4], g[3]
	mustFail(t, "two points swapped", []set{s}, 8, "not powers of one secret")
	// The last point repeated.
	s = madeUp(t, 8, 7)
	s.PowersOfTau.G1Powers[7] = s.PowersOfTau.G1Powers[6]
	mustFail(t, "the last point repeated", []set{s}, 8, "not powers of one secret")
	// Powers of one secret in G1 and the secret of another in G2.
	s = madeUp(t, 8, 7)
	s.PowersOfTau.G2Powers[1] = madeUp(t, 8, 8).PowersOfTau.G2Powers[1]
	mustFail(t, "the G2 secret of another set", []set{s}, 8, "not powers of one secret")
	// The points in reverse order after the generator.
	s = madeUp(t, 8, 7)
	rest := s.PowersOfTau.G1Powers[1:]
	for i, j := 0, len(rest)-1; i < j; i, j = i+1, j-1 {
		rest[i], rest[j] = rest[j], rest[i]
	}
	mustFail(t, "the points reversed", []set{s}, 8, "not powers of one secret")
}

func TestASetThatDoesNotStartAtTheGeneratorsIsRefused(t *testing.T) {
	// Every point of the set times two, still powers of one secret: the first is
	// not the generator.
	s := madeUp(t, 8, 7)
	for i := range s.PowersOfTau.G1Powers {
		var p bls12381.G1Affine
		if err := readPoint(&p, s.PowersOfTau.G1Powers[i]); err != nil {
			t.Fatal(err)
		}
		p.Double(&p)
		s.PowersOfTau.G1Powers[i] = g1Text(p)
	}
	mustFail(t, "G1 starting at twice the generator", []set{s}, 8, "does not start at the generators")

	// The same for G2: both points doubled.
	s = madeUp(t, 8, 7)
	for i := range s.PowersOfTau.G2Powers {
		var p bls12381.G2Affine
		if err := readPoint(&p, s.PowersOfTau.G2Powers[i]); err != nil {
			t.Fatal(err)
		}
		p.Double(&p)
		s.PowersOfTau.G2Powers[i] = g2Text(p)
	}
	mustFail(t, "G2 starting at twice the generator", []set{s}, 8, "does not start at the generators")

	// A secret of zero: the G2 power is infinity.
	s = madeUp(t, 8, 7)
	var infinity bls12381.G2Affine
	s.PowersOfTau.G2Powers[1] = g2Text(infinity)
	mustFail(t, "a G2 secret at infinity", []set{s}, 8, "the set's secret is 0 or 1")

	// The first two points swapped: the set starts at the secret's point.
	s = madeUp(t, 8, 7)
	s.PowersOfTau.G1Powers[0], s.PowersOfTau.G1Powers[1] = s.PowersOfTau.G1Powers[1], s.PowersOfTau.G1Powers[0]
	mustFail(t, "the first two points swapped", []set{s}, 8, "does not start at the generators")
}

func TestAPointThatCannotBeReadIsRefused(t *testing.T) {
	good := madeUp(t, 8, 7)
	text := good.PowersOfTau.G1Powers[3]
	cases := map[string]string{
		"not hexadecimal":      "0xzz" + text[4:],
		"odd number of digits": text[:len(text)-1],
		"one byte short":       text[:len(text)-2],
		"one byte long":        text + "00",
		"empty":                "",
		"only the prefix":      "0x",
	}
	for what, bad := range cases {
		s := madeUp(t, 8, 7)
		s.PowersOfTau.G1Powers[3] = bad
		mustFail(t, what, []set{s}, 8, "")
	}
	// A point of the curve outside the subgroup: x = 0 gives y^2 = 4.
	outside := [48]byte{}
	outside[0] = 0x80
	s := madeUp(t, 8, 7)
	s.PowersOfTau.G1Powers[3] = "0x" + hex.EncodeToString(outside[:])
	mustFail(t, "a point outside the subgroup", []set{s}, 8, "")
	// An x that is not the abscissa of any point.
	for x := byte(1); ; x++ {
		var p bls12381.G1Affine
		b := [48]byte{47: x}
		b[0] = 0x80
		if _, err := p.SetBytes(b[:]); err != nil {
			s := madeUp(t, 8, 7)
			s.PowersOfTau.G1Powers[3] = "0x" + hex.EncodeToString(b[:])
			mustFail(t, "an x with no point", []set{s}, 8, "")
			break
		}
		if x == 255 {
			t.Fatal("every small x is a point")
		}
	}
	// A bad point in G2.
	s = madeUp(t, 8, 7)
	s.PowersOfTau.G2Powers[1] = "0x80"
	mustFail(t, "a G2 point of one byte", []set{s}, 8, "")
	// A bad point in a set that is not the one chosen does not matter.
	other := madeUp(t, 16, 9)
	other.PowersOfTau.G1Powers[2] = "0xzz"
	if _, err := smallestSet([]set{madeUp(t, 8, 7), other}, 8); err != nil {
		t.Errorf("a bad point in a larger set is looked at: %v", err)
	}
	// Both with and without the prefix are read.
	for _, strip := range []bool{false, true} {
		s := madeUp(t, 8, 7)
		if strip {
			for i := range s.PowersOfTau.G1Powers {
				s.PowersOfTau.G1Powers[i] = strings.TrimPrefix(s.PowersOfTau.G1Powers[i], "0x")
			}
			for i := range s.PowersOfTau.G2Powers {
				s.PowersOfTau.G2Powers[i] = strings.TrimPrefix(s.PowersOfTau.G2Powers[i], "0x")
			}
		}
		if _, err := smallestSet([]set{s}, 8); err != nil {
			t.Errorf("strip prefix %v: %v", strip, err)
		}
	}
}

// ---------------------------------------------------------------------------
// run
// ---------------------------------------------------------------------------

// inModuleRoot runs the test from circuits/gnark, where the tool is run.
func inModuleRoot(t *testing.T) {
	t.Helper()
	old, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir("../.."); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(old) })
}

func TestRunRefusesWhatIsNotTheCeremonysTranscript(t *testing.T) {
	inModuleRoot(t)
	dir := t.TempDir()
	write := func(name, contents string) string {
		path := dir + "/" + name
		if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	for what, contents := range map[string]string{
		"an empty file":      "",
		"JSON of the shape":  `{"transcripts":[]}`,
		"a file of one byte": "x",
		"the hash as a text": transcriptHash,
		"the hash of itself": "8ed1c73857e77ae98ea23e36cdcf828ccbf32b423fddc7480de658f9d116c848\n",
	} {
		for _, check := range []bool{false, true} {
			err := run(check, []string{write("t.json", contents)})
			if err == nil || !strings.Contains(err.Error(), "SHA-256 differs") {
				t.Errorf("%s, check=%v: error %v, want the hash's", what, check, err)
			}
		}
	}
	// Nothing was written beside the committed keys.
	for _, path := range []string{proving, verifying} {
		entries, err := os.ReadDir(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if strings.HasSuffix(e.Name(), ".tmp") {
				t.Errorf("%s: a stray file %s", path, e.Name())
			}
		}
	}
}

func TestRunRefusesTheWrongArgumentsAndTheWrongPlace(t *testing.T) {
	inModuleRoot(t)
	for _, args := range [][]string{nil, {}, {"a", "b"}} {
		if err := run(false, args); err == nil || !strings.Contains(err.Error(), "name the transcript file") {
			t.Errorf("args %v: error %v", args, err)
		}
	}
	if err := run(false, []string{"does-not-exist.json"}); err == nil {
		t.Error("a missing transcript is read")
	}
	// From another directory.
	if err := os.Chdir("cmd"); err != nil {
		t.Fatal(err)
	}
	if err := run(false, []string{"x"}); err == nil || !strings.Contains(err.Error(), "run this from circuits/gnark") {
		t.Errorf("from another directory: %v", err)
	}
}

func TestTheToolsConstantsAreThoseOfTheSpec(t *testing.T) {
	if marker != "sudoku-bounty/unaudited-verifier/v1" {
		t.Errorf("the marker is %q", marker)
	}
	if len(transcriptHash) != 64 {
		t.Errorf("the transcript hash has %d digits", len(transcriptHash))
	}
	if _, err := hex.DecodeString(transcriptHash); err != nil {
		t.Errorf("the transcript hash is not hexadecimal: %v", err)
	}
	// Spec 15.16: the board sizes of the scheme, and no 16x16.
	if len(boxSides) != 2 || boxSides[0] != 2 || boxSides[1] != 3 {
		t.Errorf("the board sizes are %v", boxSides)
	}
}

func TestASetWhoseSecretIsOneIsRefused(t *testing.T) {
	// Every point is the generator: powers of 1 pass the pairing check.
	s := madeUp(t, 8, 1)
	mustFail(t, "the secret 1", []set{s}, 8, "the set's secret is 0 or 1")
}
