// Command plonk-keys derives the keys of the PLONK scheme (15.16) from the
// published transcript of Ethereum's KZG ceremony: for each board size a proving
// key and a constraint system for the prover, and a verifying key for the
// program.
//
// Nothing in it is secret or random, except the check of the points, whose
// result does not depend on its random number: whoever runs it on the same
// transcript gets the same files. With -check it compares the files with those
// that exist and writes nothing. Run it from circuits/gnark:
//
//	go run ./cmd/plonk-keys [-check] TRANSCRIPT
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/consensys/gnark-crypto/ecc"
	bls12381 "github.com/consensys/gnark-crypto/ecc/bls12-381"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/fr"
	"github.com/consensys/gnark-crypto/ecc/bls12-381/kzg"
	"github.com/consensys/gnark/backend/plonk"
	plonkbls "github.com/consensys/gnark/backend/plonk/bls12-381"

	"sudoku-bounty/circuits/gnark/circuit"
	scheme "sudoku-bounty/circuits/gnark/plonk"
)

const (
	proving   = "keys/plonk"
	verifying = "../../program/src/admission/proof/keys/plonk"

	// transcriptHash is the SHA-256 of the final transcript, as published in
	// https://blog.ethereum.org/2024/01/23/kzg-wrap.
	transcriptHash = "8ed1c73857e77ae98ea23e36cdcf828ccbf32b423fddc7480de658f9d116c848"

	// marker starts the file of every key whose verifier nobody outside the
	// project has audited.
	marker = "sudoku-bounty/unaudited-verifier/v1"
)

// boxSides are the board sizes with a large enough set in the ceremony.
var boxSides = []int{2, 3}

type transcript struct {
	Transcripts []set `json:"transcripts"`
}

type set struct {
	PowersOfTau struct {
		G1Powers []string `json:"G1Powers"`
		G2Powers []string `json:"G2Powers"`
	} `json:"powersOfTau"`
}

func main() {
	check := flag.Bool("check", false, "compare with the files that exist and write nothing")
	flag.Parse()
	if err := run(*check, flag.Args()); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(check bool, args []string) error {
	if len(args) != 1 {
		return errors.New("name the transcript file")
	}
	if _, err := os.Stat("go.mod"); err != nil {
		return errors.New("run this from circuits/gnark")
	}
	contents, err := os.ReadFile(args[0])
	if err != nil {
		return err
	}
	if hash := sha256.Sum256(contents); hex.EncodeToString(hash[:]) != transcriptHash {
		return errors.New("this is not the ceremony's final transcript: its SHA-256 differs")
	}
	var ceremony transcript
	if err := json.Unmarshal(contents, &ceremony); err != nil {
		return err
	}

	type output struct {
		path     string
		contents []byte
	}
	var outputs []output
	for _, boxSide := range boxSides {
		system, err := circuit.CompilePlonk(boxSide)
		if err != nil {
			return err
		}
		points, size := plonk.SRSSize(system)
		srs, err := smallestSet(ceremony.Transcripts, points)
		if err != nil {
			return err
		}
		lagrange := kzg.SRS{Vk: srs.Vk}
		if lagrange.Pk.G1, err = kzg.ToLagrangeG1(srs.Pk.G1[:size]); err != nil {
			return err
		}
		pk, vk, err := plonk.Setup(system, srs, &lagrange)
		if err != nil {
			return err
		}
		key, err := scheme.VerifyingKeyBytes(boxSide, vk.(*plonkbls.VerifyingKey))
		if err != nil {
			return err
		}
		var provingKey, constraints bytes.Buffer
		if _, err := pk.WriteRawTo(&provingKey); err != nil {
			return err
		}
		if _, err := system.WriteTo(&constraints); err != nil {
			return err
		}
		name := fmt.Sprintf("%[1]dx%[1]d", boxSide*boxSide)
		outputs = append(outputs,
			output{filepath.Join(verifying, name+".vk"), append([]byte(marker), key...)},
			output{filepath.Join(proving, name+".pk"), provingKey.Bytes()},
			output{filepath.Join(proving, name+".scs"), constraints.Bytes()},
		)
	}

	for _, out := range outputs {
		if check {
			existing, err := os.ReadFile(out.path)
			if err != nil {
				return err
			}
			if !bytes.Equal(existing, out.contents) {
				return fmt.Errorf("%s differs from the one derived here", out.path)
			}
			fmt.Printf("%s: the same\n", out.path)
			continue
		}
		// A file in use must not change: a new key needs a new scheme id (15.2).
		if err := os.MkdirAll(filepath.Dir(out.path), 0o755); err != nil {
			return err
		}
		file, err := os.OpenFile(out.path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			return err
		}
		_, err = file.Write(out.contents)
		if err := errors.Join(err, file.Close()); err != nil {
			return errors.Join(err, os.Remove(out.path))
		}
		fmt.Printf("%s: %d bytes\n", out.path, len(out.contents))
	}
	return nil
}

// smallestSet reads the smallest set of the ceremony with enough points and
// checks it.
func smallestSet(sets []set, points int) (*kzg.SRS, error) {
	var smallest *set
	for i := range sets {
		have := len(sets[i].PowersOfTau.G1Powers)
		if have >= points && (smallest == nil || have < len(smallest.PowersOfTau.G1Powers)) {
			smallest = &sets[i]
		}
	}
	if smallest == nil {
		return nil, fmt.Errorf("no set of the ceremony has %d points", points)
	}
	if len(smallest.PowersOfTau.G2Powers) < 2 {
		return nil, errors.New("the set has no secret in G2")
	}

	srs := new(kzg.SRS)
	srs.Pk.G1 = make([]bls12381.G1Affine, len(smallest.PowersOfTau.G1Powers))
	for i, power := range smallest.PowersOfTau.G1Powers {
		if err := readPoint(&srs.Pk.G1[i], power); err != nil {
			return nil, err
		}
	}
	for i := range srs.Vk.G2 {
		if err := readPoint(&srs.Vk.G2[i], smallest.PowersOfTau.G2Powers[i]); err != nil {
			return nil, err
		}
	}
	srs.Vk.G1 = srs.Pk.G1[0]
	if err := checkPowers(srs); err != nil {
		return nil, err
	}
	srs.Vk.Lines[0] = bls12381.PrecomputeLines(srs.Vk.G2[0])
	srs.Vk.Lines[1] = bls12381.PrecomputeLines(srs.Vk.G2[1])
	return srs, nil
}

// readPoint reads a compressed point in hexadecimal. gnark refuses one that is
// off its curve or outside its subgroup.
func readPoint(point interface{ SetBytes([]byte) (int, error) }, text string) error {
	compressed, err := hex.DecodeString(strings.TrimPrefix(text, "0x"))
	if err != nil {
		return err
	}
	read, err := point.SetBytes(compressed)
	if err != nil {
		return err
	}
	if read != len(compressed) {
		return errors.New("a point of the transcript has another length")
	}
	return nil
}

// checkPowers checks that the set starts at the standard generators and that
// its points are the powers of one secret, which is not 0 or 1: each point times
// the secret is the next one. All are checked at once, weighted with powers of a
// random number. This does not make a set trustworthy, since one whose secret
// someone knows would pass too: that rests on the transcript's SHA-256.
func checkPowers(srs *kzg.SRS) error {
	_, _, g1, g2 := bls12381.Generators()
	points := srs.Pk.G1
	if !points[0].Equal(&g1) || !srs.Vk.G2[0].Equal(&g2) {
		return errors.New("the set does not start at the generators")
	}
	if srs.Vk.G2[1].IsInfinity() || srs.Vk.G2[1].Equal(&g2) {
		return errors.New("the set's secret is 0 or 1")
	}
	var random fr.Element
	if _, err := random.SetRandom(); err != nil {
		return err
	}
	weights := make([]fr.Element, len(points)-1)
	weights[0].SetOne()
	for i := 1; i < len(weights); i++ {
		weights[i].Mul(&weights[i-1], &random)
	}
	var before, after bls12381.G1Affine
	if _, err := before.MultiExp(points[:len(points)-1], weights, ecc.MultiExpConfig{}); err != nil {
		return err
	}
	if _, err := after.MultiExp(points[1:], weights, ecc.MultiExpConfig{}); err != nil {
		return err
	}
	before.Neg(&before)
	holds, err := bls12381.PairingCheck(
		[]bls12381.G1Affine{before, after},
		[]bls12381.G2Affine{srs.Vk.G2[1], srs.Vk.G2[0]},
	)
	if err != nil {
		return err
	}
	if !holds {
		return errors.New("the set's points are not powers of one secret")
	}
	return nil
}
