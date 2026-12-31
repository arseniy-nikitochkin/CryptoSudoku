//go:build js && wasm

// Command wasm is the prover for browsers and Node (7.5), built by
// `pnpm build:prover`. It sets one global function,
// sudokuBountyGnark(key, constraintSystem), which returns
// prove(givens, solution, wallet). Both return a string instead when they fail.
package main

import (
	"syscall/js"

	"github.com/consensys/gnark/logger"

	"sudoku-bounty/circuits/gnark/prover"
)

func main() {
	logger.Disable()
	js.Global().Set("sudokuBountyGnark", js.FuncOf(func(_ js.Value, files []js.Value) any {
		p, err := prover.New(toGo(files[0]), toGo(files[1]))
		if err != nil {
			return err.Error()
		}
		return js.FuncOf(func(_ js.Value, statement []js.Value) any {
			proof, err := p.Prove(toGo(statement[0]), toGo(statement[1]), toGo(statement[2]))
			if err != nil {
				return err.Error()
			}
			out := js.Global().Get("Uint8Array").New(len(proof))
			js.CopyBytesToJS(out, proof)
			return out
		})
	}))
	select {}
}

func toGo(array js.Value) []byte {
	out := make([]byte, array.Length())
	js.CopyBytesToGo(out, array)
	return out
}
