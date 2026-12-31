// Proves the 4x4 statement in headless Chrome, prints sizes and times, and has the
// built verifier program check the browser's proof (README.md says how to run it).

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync } from "node:zlib";

const chrome = process.env.CHROME;
if (!chrome) throw new Error("set CHROME to a Chrome or chrome-headless-shell binary");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "target", "web-measure");
const run = (command, args, env = {}) =>
  execFileSync(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });

mkdirSync(out, { recursive: true });
run("cargo", ["build", "-p", "groth16-4x4-web", "--profile", "web", "--target", "wasm32-unknown-unknown"]);
run(join(root, "target/tools/bin/wasm-bindgen"), [
  "target/wasm32-unknown-unknown/web/groth16_4x4_web.wasm",
  "--target", "web", "--no-typescript", "--out-dir", out,
]);
run("cargo", ["run", "--release", "--bin", "web_key", "--", join(out, "proving.key")]);

// The wallet, givens and solution of onchain/tests/verify.rs.
const testCase = {
  wallet: Array(32).fill(0xfe),
  givens: [1, 0, 0, 4, 0, 0, 1, 0, 0, 1, 0, 0, 4, 0, 0, 1],
  solution: [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1],
  runs: 20,
};

const types = { html: "text/html", js: "text/javascript", wasm: "application/wasm" };
const { promise, resolve, reject } = Promise.withResolvers();
const server = createServer((request, response) => {
  if (request.method === "POST") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      response.end();
      resolve(JSON.parse(body));
    });
    return;
  }
  const name = request.url === "/" ? "index.html" : request.url.slice(1);
  if (name === "case.json") return void response.end(JSON.stringify(testCase));
  if (!["index.html", "groth16_4x4_web.js", "groth16_4x4_web_bg.wasm", "proving.key"].includes(name)) {
    return void response.writeHead(404).end();
  }
  const folder = name === "index.html" ? join(root, "web") : out;
  response.setHeader("content-type", types[name.split(".").pop()] ?? "application/octet-stream");
  response.end(readFileSync(join(folder, name)));
});
await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
const profile = mkdtempSync(join(tmpdir(), "prover-"));
const browser = spawn(chrome, [
  "--headless", `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`,
], { stdio: "ignore" });
browser.on("error", reject);
const timeout = setTimeout(() => reject(new Error("no result in 60 s")), 60_000);

let result;
try {
  result = await promise;
} finally {
  clearTimeout(timeout);
  const closed = new Promise((exit) => browser.once("exit", exit));
  if (browser.kill()) await closed;
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
if (result.error) throw new Error(result.error);
if (!result.refused) throw new Error("the prover accepted a wrong solution");

const size = (name) => {
  const bytes = readFileSync(join(out, name));
  return `${name}: ${bytes.length} bytes, ${brotliCompressSync(bytes).length} with brotli`;
};
const times = result.times.toSorted((a, b) => a - b);
console.log(size("groth16_4x4_web_bg.wasm"));
console.log(size("groth16_4x4_web.js"));
console.log(size("proving.key"));
console.log(`module ready: ${result.load.toFixed(0)} ms, key read: ${result.key.toFixed(0)} ms`);
console.log(`proving, ${times.length} runs: first ${result.times[0].toFixed(0)} ms, median ${times[times.length >> 1].toFixed(0)} ms, slowest ${times.at(-1).toFixed(0)} ms`);

const proof = join(out, "proof.bin");
writeFileSync(proof, Uint8Array.from(result.proof));
run("cargo", ["test", "--release", "-p", "groth16-4x4-onchain", "a_browser_proof", "--", "--ignored"], { BROWSER_PROOF: proof });
