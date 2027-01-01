// Builds the provers for browsers and Node (spec 7.5).
//
//   circuits/arkworks-wasm  ->  sdk/ts/provers/arkworks/generated/     (Rust)
//   circuits/plonky3-wasm   ->  sdk/ts/provers/plonky3/generated/      (Rust)
//   circuits/gnark          ->  sdk/ts/provers/gnark/generated/        (Go)
//                               sdk/ts/provers/gnark-plonk/generated/  (Go)
//
// `pnpm build:prover` builds all, `pnpm build:prover gnark` one of them. The
// results are committed, so that the SDK and the app build without Rust and Go.
// Run it after a change to a circuit or prover. The proving keys are not part of
// a module: they are read from the keys/ folder of each circuit.

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args, { cwd = root, env = {} } = {}) =>
  execFileSync(command, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
const goFolder = join(root, "circuits", "gnark");
const read = (command, args, { cwd = root } = {}) =>
  execFileSync(command, args, { cwd, encoding: "utf8" }).trim();

function rustModule(out, crate) {
  const target = "wasm32-unknown-unknown";
  // The command-line tool must be the version of the library in Cargo.lock.
  const version = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(
    readFileSync(join(root, "Cargo.lock"), "utf8"),
  )?.[1];
  if (!version) throw new Error("Cargo.lock has no wasm-bindgen");
  const tools = join(root, "target", "tools", `wasm-bindgen-${version}`);
  const bindgen = join(tools, "bin", "wasm-bindgen");
  if (!existsSync(bindgen)) {
    run("cargo", ["install", "wasm-bindgen-cli", "--version", version, "--locked", "--root", tools]);
  }
  run("rustup", ["target", "add", target]);

  // Panic messages name source files. The paths of this machine are replaced, so
  // that the module does not tell who built it, or where.
  const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
  const remap = [
    [homedir(), "/home"],
    [cargoHome, "/cargo"],
    [read("rustc", ["--print", "sysroot"]), "/rust"],
    [root, "/sudoku-bounty"],
  ].flatMap(([from, to]) => ["--remap-path-prefix", `${from}=${to}`]);
  run("cargo", ["build", "-p", crate, "--profile", "wasm", "--target", target], {
    env: { CARGO_ENCODED_RUSTFLAGS: remap.join("\x1f") },
  });

  run(bindgen, [
    join("target", target, "wasm", `${crate.replaceAll("-", "_")}.wasm`),
    "--target", "web",
    "--out-name", "prover",
    "--remove-name-section",
    "--remove-producers-section",
    "--out-dir", out,
  ]);
}

function goModule(out, command) {
  // The module and Go's loader must come from the same compiler, the one go.mod names.
  const wanted = /^go (\S+)$/m.exec(readFileSync(join(goFolder, "go.mod"), "utf8"))[1];
  const have = read("go", ["env", "GOVERSION"], { cwd: goFolder });
  if (have !== `go${wanted}`) throw new Error(`Go ${wanted} is needed; this is ${have}`);
  mkdirSync(out, { recursive: true });
  // -trimpath leaves the paths of this machine out, and -buildvcs=false the state of
  // the repository, so that CI can build the same file and compare.
  run("go", ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", join(out, "prover.wasm"), command], {
    cwd: goFolder,
    env: { GOOS: "js", GOARCH: "wasm" },
  });
  chmodSync(join(out, "prover.wasm"), 0o644); // Go marks it as executable.
}

function gnark(out) {
  goModule(out, "./cmd/wasm");
  // Go's loader belongs to the compiler's version, which go.mod fixes. The PLONK
  // prover uses this copy too.
  const loader = join(read("go", ["env", "GOROOT"], { cwd: goFolder }), "lib", "wasm", "wasm_exec.js");
  copyFileSync(loader, join(out, "wasm_exec.js"));
}

const builders = {
  arkworks: (out) => rustModule(out, "sudoku-prover-arkworks-wasm"),
  plonky3: (out) => rustModule(out, "sudoku-prover-plonky3-wasm"),
  gnark,
  "gnark-plonk": (out) => goModule(out, "./cmd/wasm-plonk"),
};
const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(builders);
for (const name of names) {
  if (!Object.hasOwn(builders, name)) throw new Error(`There is no prover ${name}`);
  // Built beside the committed module, which is replaced only by a complete one.
  const out = join(root, "sdk", "ts", "provers", name, "generated");
  const fresh = join(root, "target", "provers", name);
  rmSync(fresh, { recursive: true, force: true });
  builders[name](fresh);
  for (const file of readdirSync(fresh)) {
    if (readFileSync(join(fresh, file)).includes(homedir())) {
      throw new Error(`${name}/${file} contains a path of this machine`);
    }
  }
  rmSync(out, { recursive: true, force: true });
  renameSync(fresh, out);
}
