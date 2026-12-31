// Command devnet-setup makes the devnet test keys of the second scheme (15.6,
// 15.14): for each board size a proving key and a constraint system for the
// prover, and a verifying key for the program.
//
// The setup is run by one party and is insecure by design: whoever runs it could
// keep its secrets and forge proofs. gnark draws them from the operating system
// and they are gone when the program ends. Keys that bounties already use must
// not be replaced: a new key needs a new scheme id (15.2), so the command writes
// nothing when one of the files exists. Run it from circuits/gnark.
package main

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/consensys/gnark/backend/groth16"
	bls12381 "github.com/consensys/gnark/backend/groth16/bls12-381"

	"sudoku-bounty/circuits/gnark/circuit"
	"sudoku-bounty/circuits/gnark/prover"
)

const (
	proving   = "keys"
	verifying = "../../program/src/admission/proof/keys/gnark"

	// insecureSetupMarker starts the file of every verifying key made by a
	// one-party setup.
	insecureSetupMarker = "sudoku-bounty/insecure-test-setup/v1"
)

var boxSides = []int{2, 3, 4}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	if _, err := os.Stat("go.mod"); err != nil {
		return errors.New("run this from circuits/gnark")
	}
	for _, boxSide := range boxSides {
		for _, path := range files(boxSide) {
			if _, err := os.Stat(path); err == nil {
				return fmt.Errorf("%s exists", path)
			} else if !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
	}
	// Every key is made before the first file is written, and a failure removes
	// what was written, so that no incomplete set stays behind.
	type output struct {
		path     string
		contents []byte
	}
	var outputs []output
	for _, boxSide := range boxSides {
		system, err := circuit.Compile(boxSide)
		if err != nil {
			return err
		}
		pk, vk, err := groth16.Setup(system)
		if err != nil {
			return err
		}
		key, err := prover.VerifyingKeyBytes(boxSide, vk.(*bls12381.VerifyingKey))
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
		paths := files(boxSide)
		outputs = append(outputs,
			output{paths[0], append([]byte(insecureSetupMarker), key...)},
			output{paths[1], provingKey.Bytes()},
			output{paths[2], constraints.Bytes()},
		)
	}
	for _, folder := range []string{verifying, proving} {
		if err := os.MkdirAll(folder, 0o755); err != nil {
			return err
		}
	}
	for i, out := range outputs {
		if err := writeNew(out.path, out.contents); err != nil {
			for _, written := range outputs[:i] {
				err = errors.Join(err, os.Remove(written.path))
			}
			return err
		}
	}
	return nil
}

// files are the verifying key, the proving key and the constraint system.
func files(boxSide int) []string {
	size := fmt.Sprintf("%[1]dx%[1]d", boxSide*boxSide)
	return []string{
		filepath.Join(verifying, size+".vk"),
		filepath.Join(proving, size+".pk"),
		filepath.Join(proving, size+".r1cs"),
	}
}

func writeNew(path string, contents []byte) error {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = file.Write(contents)
	if err := errors.Join(err, file.Close()); err != nil {
		return errors.Join(err, os.Remove(path))
	}
	fmt.Printf("%s: %d bytes\n", path, len(contents))
	return nil
}
