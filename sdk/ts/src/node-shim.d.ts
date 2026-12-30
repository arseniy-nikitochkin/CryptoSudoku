// Minimal declarations for the Node modules the file store uses, so the package
// type checks without @types/node (not a dependency of the SDK).
declare module "node:fs/promises" {
  export function mkdir(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): Promise<string | undefined>;
  export function chmod(path: string, mode: number): Promise<void>;
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function readdir(path: string): Promise<string[]>;
  export function rename(from: string, to: string): Promise<void>;
  export function link(existing: string, created: string): Promise<void>;
  export function open(
    path: string,
    flags: string,
    mode?: number,
  ): Promise<{
    writeFile(data: string, encoding: "utf8"): Promise<void>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }>;
  export function unlink(path: string): Promise<void>;
  export function writeFile(
    path: string,
    data: string,
    options: { encoding: "utf8"; mode?: number; flag?: string },
  ): Promise<void>;
}
declare module "node:crypto" {
  export function randomBytes(size: number): { toString(encoding: "hex"): string };
}
