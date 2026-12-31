pragma circom 2.2.3;

// Statement v1 of the specification (15.3) in Circom: the rules of 15.12,
// written once for every board size. Compile it with `--prime bls12381`.

// The bytes packed into one public input (15.3).
function chunkLength() { return 31; }

// The public inputs that `length` bytes take.
function chunks(length) { return (length + chunkLength() - 1) \ chunkLength(); }

// Whether two cells share a row, a column or a box.
function see(i, j, boxSide) {
    var side = boxSide * boxSide;
    var row = i \ side;
    var column = i % side;
    var otherRow = j \ side;
    var otherColumn = j % side;
    if (row == otherRow || column == otherColumn) { return 1; }
    if (row \ boxSide == otherRow \ boxSide && column \ boxSide == otherColumn \ boxSide) { return 1; }
    return 0;
}

// Two values differ exactly when their difference has an inverse. `<--` only
// computes the inverse; the line below it is the rule. For equal values there is
// no inverse, and no other value satisfies the rule.
template Different() {
    signal input a;
    signal input b;
    signal inverse;
    inverse <-- a == b ? 0 : 1 / (a - b);
    inverse * (a - b) === 1;
}

// The value is one of 1 to `side`.
template InRange(side) {
    signal input value;
    signal products[side - 1];
    products[0] <== (value - 1) * (value - 2);
    for (var k = 3; k <= side; k++) {
        products[k - 2] <== products[k - 3] * (value - k);
    }
    products[side - 2] === 0;
}

// The input is a factor in a constraint of its own. A proof is tied to its
// public inputs only if none of them could be left out of the first factors
// (15.14).
template Used() {
    signal input value;
    signal square <== value * value;
}

template Sudoku(boxSide) {
    var side = boxSide * boxSide;
    var cellCount = side * side;
    var walletChunks = chunks(32);
    var givensChunks = chunks(cellCount);

    // The packed public inputs, in the order the program passes them.
    signal input wallet[walletChunks];
    signal input givens[givensChunks];
    // The solution, and the givens with one signal per cell, in row-major order.
    // An empty clue is 0.
    signal input cells[cellCount];
    signal input clues[cellCount];

    for (var i = 0; i < cellCount; i++) {
        // A clue is 0 or its cell.
        clues[i] * (cells[i] - clues[i]) === 0;
        InRange(side)(cells[i]);
    }
    for (var i = 0; i < cellCount; i++) {
        for (var j = i + 1; j < cellCount; j++) {
            if (see(i, j, boxSide)) { Different()(cells[i], cells[j]); }
        }
    }

    // The packed clues are the public givens.
    for (var k = 0; k < givensChunks; k++) {
        var packed = 0;
        for (var i = 0; i < chunkLength() && k * chunkLength() + i < cellCount; i++) {
            packed += clues[k * chunkLength() + i] * (1 << (8 * i));
        }
        packed === givens[k];
    }

    for (var k = 0; k < walletChunks; k++) { Used()(wallet[k]); }
    for (var k = 0; k < givensChunks; k++) { Used()(givens[k]); }
}
