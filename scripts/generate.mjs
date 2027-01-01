// Generates the IDL and the TypeScript and Rust clients from the Rust annotations.
//
//   Shank annotations (program/src/idl.rs, program/src/lib.rs)
//     -> idl/sudoku_bounty.json          Shank IDL
//     -> idl/sudoku_bounty.codama.json   Codama tree, after the updates below
//     -> clients/js/src/generated/       Solana Kit client
//     -> clients/rust/src/generated/     Rust client, formatted with rustfmt
//
// The program address comes from `declare_id!` in program/src/lib.rs only.
// The output depends on nothing but the inputs, so a second run changes nothing.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import renderJs from "@codama/renderers-js";
import renderRust from "@codama/renderers-rust";
import {
  accountNode,
  bottomUpTransformerVisitor,
  instructionAccountNode,
  constantPdaSeedNodeFromString,
  createFromRoot,
  numberTypeNode,
  numberValueNode,
  publicKeyTypeNode,
  publicKeyValueNode,
  setAccountDiscriminatorFromFieldVisitor,
  setFixedAccountSizesVisitor,
  setInstructionAccountDefaultValuesVisitor,
  transformU8ArraysToBytesVisitor,
  updateAccountsVisitor,
  variablePdaSeedNode,
} from "codama";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shankVersion = "0.4.9";
// One directory per version, so a version bump cannot reuse an old binary.
const shankRoot = join(root, "target", "tools", `shank-${shankVersion}`);
const shank = join(shankRoot, "bin", "shank");
const idlName = "sudoku_bounty";

// Shank. Installed into target/tools/shank-<version>, never into the global cargo directory.
if (!existsSync(shank)) {
  execFileSync(
    "cargo",
    ["install", "shank-cli", "--version", shankVersion, "--locked", "--root", shankRoot],
    { cwd: root, stdio: "inherit" },
  );
}
execFileSync(
  shank,
  ["idl", "--crate-root", "program", "--out-dir", "idl", "--out-filename", `${idlName}.json`],
  { cwd: root, stdio: "inherit" },
);

// Codama tree.
const idlPath = join(root, "idl", `${idlName}.json`);
const idl = JSON.parse(readFileSync(idlPath, "utf8"));
const codama = createFromRoot(rootNodeFromAnchor(idl));

// The common account rules of rootNodeFromAnchor give tokenProgram a default
// (SPL Token). The caller chooses SPL Token or Token-2022, so it has none.
codama.update(
  bottomUpTransformerVisitor([
    {
      select: "[instructionAccountNode]tokenProgram",
      transform: (node) => {
        const { defaultValue: _removed, ...rest } = node;
        return instructionAccountNode(rest);
      },
    },
  ]),
);

// The program address is the one `declare_id!` gave Shank: it must be a base58
// address of 32 bytes.
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Length(text) {
  let value = 0n;
  let zeros = 0;
  for (const char of text) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return -1;
    value = value * 58n + BigInt(digit);
  }
  for (const char of text) {
    if (char !== "1") break;
    zeros += 1;
  }
  return zeros + (value === 0n ? 0 : Math.ceil(value.toString(16).length / 2));
}
const address = idl.metadata?.address;
if (typeof address !== "string" || base58Length(address) !== 32) {
  throw new Error(
    `idl/${idlName}.json has no valid program address (${JSON.stringify(address)}). ` +
      "Set a base58 address of 32 bytes in declare_id! in program/src/lib.rs.",
  );
}

// PDAs of spec 5.1 and 15.10. The id is the u64 the creator chose, little-endian.
codama.update(
  updateAccountsVisitor({
    bounty: {
      seeds: [
        constantPdaSeedNodeFromString("utf8", "bounty"),
        variablePdaSeedNode("creator", publicKeyTypeNode(), "Who funded the bounty"),
        variablePdaSeedNode("id", numberTypeNode("u64"), "The id the creator chose"),
      ],
    },
    submission: {
      seeds: [
        constantPdaSeedNodeFromString("utf8", "submission"),
        variablePdaSeedNode("bounty", publicKeyTypeNode(), "The bounty it belongs to"),
        variablePdaSeedNode("solver", publicKeyTypeNode(), "Who committed"),
      ],
    },
    winnerRecord: {
      seeds: [
        constantPdaSeedNodeFromString("utf8", "winner"),
        variablePdaSeedNode("bounty", publicKeyTypeNode(), "The bounty that was won"),
        variablePdaSeedNode("solver", publicKeyTypeNode(), "Who won"),
      ],
    },
    proofUpload: {
      seeds: [
        constantPdaSeedNodeFromString("utf8", "proof"),
        variablePdaSeedNode("bounty", publicKeyTypeNode(), "The bounty the proof is for"),
        variablePdaSeedNode("solver", publicKeyTypeNode(), "Who writes the proof"),
      ],
    },
  }),
);

// The first byte of each account is its constant discriminator (spec 5.1, 15.10).
codama.update(
  setAccountDiscriminatorFromFieldVisitor({
    bounty: { field: "discriminator", value: numberValueNode(1) },
    submission: { field: "discriminator", value: numberValueNode(2) },
    winnerRecord: { field: "discriminator", value: numberValueNode(3) },
    proofUpload: { field: "discriminator", value: numberValueNode(4) },
  }),
);

// Fixed account sizes (536, 112 and 75 bytes) and byte arrays as bytes: the
// 32-byte commitment and the 256 cells.
codama.update(setFixedAccountSizesVisitor());
// A proof upload has no fixed size: its fields are a header, and the proof is the
// rest of the account.
codama.update(
  bottomUpTransformerVisitor([
    {
      select: "[accountNode]proofUpload",
      transform: (node) => {
        const { size: _removed, ...rest } = node;
        return accountNode(rest);
      },
    },
  ]),
);
codama.update(transformU8ArraysToBytesVisitor([32, 256]));

// Defaults only for what is constant. The token programs are not: the caller
// chooses SPL Token or Token-2022.
codama.update(
  setInstructionAccountDefaultValuesVisitor([
    {
      account: "systemProgram",
      defaultValue: publicKeyValueNode("11111111111111111111111111111111", "systemProgram"),
    },
    {
      account: "associatedTokenProgram",
      defaultValue: publicKeyValueNode(
        "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        "associatedTokenProgram",
      ),
    },
  ]),
);

writeFileSync(
  join(root, "idl", `${idlName}.codama.json`),
  `${JSON.stringify(JSON.parse(codama.getJson()), null, 2)}\n`,
);

// Solana Kit client. The package.json is hand-written, so it is not synced.
await codama.accept(
  renderJs(join(root, "clients", "js"), {
    deleteFolderBeforeRendering: true,
    erasableSyntax: true,
    importExtension: "ts",
    kitImportStrategy: "rootOnly",
    syncPackageJson: false,
  }),
);

// Rust client. Cargo.toml and src/lib.rs are hand-written, so they are not
// synced. The program does not use Anchor, and the Rust SDK reads accounts
// through its own transport, so the Anchor traits stay out (spec 7.1).
await codama.accept(
  renderRust(join(root, "clients", "rust"), {
    anchorTraits: false,
    deleteFolderBeforeRendering: true,
    syncCargoToml: false,
  }),
);

// The renderer prints a warning that solana-account and solana-rpc-client are
// missing from Cargo.toml. It is expected: they serve only the `fetch` feature,
// which the crate leaves undeclared (spec 7.1).
//
// The renderer formats only with `formatCode`, runs `cargo fmt` on the whole
// crate, and logs and goes on when that fails. Here rustfmt formats the generated
// files alone (rustfmt follows the `mod` declarations from mod.rs), is run from
// the repository root so that it is the one in rust-toolchain.toml, and stops the
// script on failure. The edition is the workspace's.
const cargoToml = readFileSync(join(root, "Cargo.toml"), "utf8");
const edition = /\[workspace\.package\][^[]*?edition\s*=\s*"(\d+)"/.exec(cargoToml)?.[1];
if (edition === undefined) {
  throw new Error("Cargo.toml has no edition under [workspace.package].");
}
execFileSync(
  "rustfmt",
  ["--edition", edition, join("clients", "rust", "src", "generated", "mod.rs")],
  { cwd: root, stdio: "inherit" },
);

console.log(
  `program ${address}: idl/${idlName}.json, idl/${idlName}.codama.json, clients/js/src/generated, clients/rust/src/generated`,
);
