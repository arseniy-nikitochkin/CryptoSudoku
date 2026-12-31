pragma circom 2.2.3;

include "sudoku.circom";

component main {public [wallet, givens]} = Sudoku(4);
