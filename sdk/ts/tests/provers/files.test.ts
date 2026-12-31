// The loader of the provers (`provers/shared/files.ts`, spec 7.5 "Provers", 15.12): it reads `file:`,
// `http:` and `data:` addresses, a failing response is an error, a key whose SHA-256 is not the
// pinned one is refused, and a load that failed is tried again by the next call.

import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchBytes, fetchPinned, once } from "../../provers/shared/files.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const PAYLOAD = Uint8Array.from({ length: 1_000 }, (_, i) => (i * 7 + 3) % 256);

let directory = "";
let server: Server;
let base = "";
const requests: string[] = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "sudoku-files-"));
  await writeFile(join(directory, "payload.bin"), PAYLOAD);
  await writeFile(join(directory, "empty.bin"), new Uint8Array(0));
  server = createServer((request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/payload") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(Buffer.from(PAYLOAD));
    } else if (request.url === "/empty") {
      response.writeHead(200);
      response.end();
    } else if (request.url === "/forbidden") {
      response.writeHead(403);
      response.end("no");
    } else if (request.url === "/broken") {
      response.writeHead(500);
      response.end("boom");
    } else if (request.url === "/dies") {
      request.socket.destroy();
    } else {
      response.writeHead(404);
      response.end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(directory, { recursive: true, force: true });
});

describe("fetchBytes", () => {
  it("reads a file: address, every byte", async () => {
    const bytes = await fetchBytes(pathToFileURL(join(directory, "payload.bin")));
    expect(Array.from(bytes)).toEqual(Array.from(PAYLOAD));
    expect(await fetchBytes(pathToFileURL(join(directory, "empty.bin")))).toHaveLength(0);
  });

  it("a file: address that does not exist is an error, not an empty answer", async () => {
    await expect(fetchBytes(pathToFileURL(join(directory, "missing.bin")))).rejects.toThrow();
  });

  it("reads an http: address through fetch, every byte", async () => {
    const bytes = await fetchBytes(new URL(`${base}/payload`));
    expect(Array.from(bytes)).toEqual(Array.from(PAYLOAD));
    expect(requests).toContain("/payload");
    expect(await fetchBytes(new URL(`${base}/empty`))).toHaveLength(0);
  });

  for (const [path, status] of [
    ["/missing", 404],
    ["/forbidden", 403],
    ["/broken", 500],
  ] as const) {
    it(`an http: answer ${status} is an error that names the path and the status`, async () => {
      const error = await fetchBytes(new URL(`${base}${path}`)).then(
        () => null,
        (caught: unknown) => caught as Error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toContain(path);
      expect(error?.message).toContain(String(status));
    });
  }

  it("a connection that dies, and one that is refused, are errors", async () => {
    await expect(fetchBytes(new URL(`${base}/dies`))).rejects.toThrow();
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(fetchBytes(new URL(`http://127.0.0.1:${port}/x`))).rejects.toThrow();
  });

  it("reads a data: address with base64 content, with or without a media type, without a request", async () => {
    const encoded = Buffer.from(PAYLOAD).toString("base64");
    const before = requests.length;
    for (const prefix of [
      "data:application/octet-stream;base64,",
      "data:;base64,",
      "data:text/plain;charset=utf-8;base64,",
    ]) {
      const bytes = await fetchBytes(new URL(`${prefix}${encoded}`));
      expect(Array.from(bytes), prefix).toEqual(Array.from(PAYLOAD));
    }
    expect(await fetchBytes(new URL("data:application/octet-stream;base64,"))).toHaveLength(0);
    expect(requests).toHaveLength(before);
  });

  it("a data: address keeps every byte value from 0 to 255", async () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const bytes = await fetchBytes(new URL(`data:;base64,${Buffer.from(all).toString("base64")}`));
    expect(Array.from(bytes)).toEqual(Array.from(all));
  });
});

describe("fetchPinned", () => {
  it("gives the bytes when the SHA-256 is the pinned one, for every protocol", async () => {
    const pinned = sha256(PAYLOAD);
    for (const url of [
      pathToFileURL(join(directory, "payload.bin")),
      new URL(`${base}/payload`),
      new URL(`data:;base64,${Buffer.from(PAYLOAD).toString("base64")}`),
    ]) {
      const bytes = await fetchPinned({ url: () => url, sha256: pinned });
      expect(sha256(bytes)).toBe(pinned);
    }
  });

  it("refuses bytes whose hash differs, by one byte or by one trailing byte, and says it is not the key it was built with", async () => {
    const pinned = sha256(PAYLOAD);
    for (const changed of [
      Uint8Array.from(PAYLOAD, (v, i) => (i === 500 ? v ^ 1 : v)),
      Uint8Array.from([...PAYLOAD, 0]),
      PAYLOAD.slice(0, PAYLOAD.length - 1),
      new Uint8Array(0),
    ]) {
      const url = new URL(`data:;base64,${Buffer.from(changed).toString("base64")}`);
      const error = await fetchPinned({ url: () => url, sha256: pinned }).then(
        () => null,
        (caught: unknown) => caught as Error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toContain("not the one this SDK was built with");
    }
  });

  it("compares the hash as lowercase hex: an uppercase pin does not match", async () => {
    const url = new URL(`data:;base64,${Buffer.from(PAYLOAD).toString("base64")}`);
    await expect(
      fetchPinned({ url: () => url, sha256: sha256(PAYLOAD).toUpperCase() }),
    ).rejects.toThrow();
  });

  it("a failing response is the loader's error, not a hash error", async () => {
    const error = await fetchPinned({
      url: () => new URL(`${base}/missing`),
      sha256: sha256(PAYLOAD),
    }).then(
      () => null,
      (caught: unknown) => caught as Error,
    );
    expect(error?.message).toContain("404");
    expect(error?.message).not.toContain("built with");
  });
});

describe("once", () => {
  it("runs the load once per key and keeps the result, also for calls at the same time", async () => {
    let runs = 0;
    const load = once(async (key: string) => {
      runs++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return `${key}!`;
    });
    const [a, b] = await Promise.all([load("x"), load("x")]);
    expect([a, b]).toEqual(["x!", "x!"]);
    expect(await load("x")).toBe("x!");
    expect(runs).toBe(1);
    expect(await load("y")).toBe("y!");
    expect(runs).toBe(2);
  });

  it("a failed load is tried again by the next call; a later success is kept", async () => {
    let runs = 0;
    const load = once(async (_key: number) => {
      runs++;
      if (runs < 3) throw new Error(`failure ${runs}`);
      return "loaded";
    });
    await expect(load(1)).rejects.toThrow("failure 1");
    await expect(load(1)).rejects.toThrow("failure 2");
    expect(await load(1)).toBe("loaded");
    expect(await load(1)).toBe("loaded");
    expect(runs).toBe(3);
  });

  it("a failure of one key does not touch the others, and callers waiting together all see the failure", async () => {
    const load = once(async (key: string) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (key === "bad") throw new Error("bad key");
      return key;
    });
    const results = await Promise.allSettled([load("bad"), load("bad"), load("good")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    expect(await load("good")).toBe("good");
  });
});
