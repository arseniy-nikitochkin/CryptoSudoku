/**
 * Salted Merkle trees over SHA-256, standing in for the hiding Merkle
 * commitment of Plonky3's hiding mode (spec 15.7).
 *
 * - A leaf is a row of field elements, each 2 bytes little-endian, plus a salt.
 *   Its hash is `SHA-256(0x00 ‖ salt ‖ row)`.
 * - A node is `SHA-256(0x01 ‖ left ‖ right)`.
 * The leading byte separates leaves from nodes, so a node can never be passed
 * off as a leaf. Leaf counts are powers of two.
 */

import { concat, encodeElements, sha256, toHex } from "./bytes.ts";

const LEAF_TAG = new Uint8Array([0x00]);
const NODE_TAG = new Uint8Array([0x01]);

/** One leaf as drawn: its row, its salt and its hash. */
export interface MerkleLeafView {
  readonly index: number;
  /** The row of field elements the leaf commits to. */
  readonly values: readonly number[];
  /** Hex. The hiding mode's randomness, from the lab's fixed seed. */
  readonly salt: string;
  /** Hex. */
  readonly hash: string;
}

/** A whole tree, every level as hex, leaves first. */
export interface MerkleTreeView {
  readonly label: string;
  readonly leaves: readonly MerkleLeafView[];
  /** `levels[0]` holds the leaf hashes, the last level holds only the root. */
  readonly levels: readonly (readonly string[])[];
  /** Hex. */
  readonly root: string;
}

/** One sibling on an authentication path. */
export interface MerkleSiblingView {
  /** 0 for the leaf level. */
  readonly level: number;
  /** Hex. */
  readonly hash: string;
  /** Where the sibling sits next to the node on the path. */
  readonly side: "left" | "right";
}

/** An authentication path, as drawn: the leaf, the siblings and the nodes they produce. */
export interface MerklePathView {
  readonly leafIndex: number;
  /** Hex. */
  readonly leafHash: string;
  readonly siblings: readonly MerkleSiblingView[];
  /** Hex. The node at each level, from the leaf hash up to the computed root. */
  readonly nodes: readonly string[];
  /** Hex. The root these siblings produce, which the verifier compares with the commitment. */
  readonly computedRoot: string;
}

/** A built tree: raw bytes for proofs and views for drawing. */
export interface MerkleTree {
  readonly levels: readonly (readonly Uint8Array[])[];
  readonly root: Uint8Array;
  readonly view: MerkleTreeView;
}

/** The hash of a leaf: `SHA-256(0x00 ‖ salt ‖ row)`. */
export function hashLeaf(values: readonly number[], salt: Uint8Array): Promise<Uint8Array> {
  return sha256(concat(LEAF_TAG, salt, encodeElements(values)));
}

/** The hash of a node: `SHA-256(0x01 ‖ left ‖ right)`. */
export function hashNode(left: Uint8Array, right: Uint8Array): Promise<Uint8Array> {
  return sha256(concat(NODE_TAG, left, right));
}

/** Builds the tree over `rows`, salting row i with `salts[i]`. */
export async function buildMerkleTree(
  label: string,
  rows: readonly (readonly number[])[],
  salts: readonly Uint8Array[],
): Promise<MerkleTree> {
  const n = rows.length;
  if (n === 0 || (n & (n - 1)) !== 0) throw new RangeError("leaf count must be a power of two");
  if (salts.length !== n) throw new RangeError("one salt per leaf");
  const leafHashes = await Promise.all(rows.map((row, i) => hashLeaf(row, salts[i] as Uint8Array)));
  const levels: Uint8Array[][] = [leafHashes];
  let current = leafHashes;
  while (current.length > 1) {
    const pairs: Promise<Uint8Array>[] = [];
    for (let i = 0; i < current.length; i += 2) {
      pairs.push(hashNode(current[i] as Uint8Array, current[i + 1] as Uint8Array));
    }
    current = await Promise.all(pairs);
    levels.push(current);
  }
  const root = current[0] as Uint8Array;
  return {
    levels,
    root,
    view: {
      label,
      leaves: rows.map((values, index) => ({
        index,
        values: [...values],
        salt: toHex(salts[index] as Uint8Array),
        hash: toHex(leafHashes[index] as Uint8Array),
      })),
      levels: levels.map((level) => level.map(toHex)),
      root: toHex(root),
    },
  };
}

/** The siblings of leaf `index`, from the leaf level up. */
export function merklePath(tree: MerkleTree, index: number): Uint8Array[] {
  const siblings: Uint8Array[] = [];
  let i = index;
  for (let level = 0; level < tree.levels.length - 1; level++) {
    siblings.push(tree.levels[level]?.[i ^ 1] as Uint8Array);
    i >>>= 1;
  }
  return siblings;
}

/** The path of leaf `index` as drawn, read from the built tree's levels without hashing. */
export function pathView(tree: MerkleTree, index: number): MerklePathView {
  const siblings: MerkleSiblingView[] = [];
  const nodes: string[] = [];
  let i = index;
  for (let level = 0; level < tree.levels.length; level++) {
    nodes.push(tree.view.levels[level]?.[i] ?? "");
    if (level < tree.levels.length - 1) {
      siblings.push({
        level,
        hash: tree.view.levels[level]?.[i ^ 1] ?? "",
        side: (i & 1) === 1 ? "left" : "right",
      });
    }
    i >>>= 1;
  }
  return {
    leafIndex: index,
    leafHash: tree.view.levels[0]?.[index] ?? "",
    siblings,
    nodes,
    computedRoot: tree.view.root,
  };
}

/** Walks a path up from a leaf hash, returning every node and the computed root. */
export async function walkPath(
  leafIndex: number,
  leafHash: Uint8Array,
  siblings: readonly Uint8Array[],
): Promise<MerklePathView & { readonly root: Uint8Array }> {
  let node = leafHash;
  let i = leafIndex;
  const nodes = [toHex(node)];
  const views: MerkleSiblingView[] = [];
  for (let level = 0; level < siblings.length; level++) {
    const sibling = siblings[level] as Uint8Array;
    const siblingOnLeft = (i & 1) === 1;
    views.push({ level, hash: toHex(sibling), side: siblingOnLeft ? "left" : "right" });
    node = siblingOnLeft ? await hashNode(sibling, node) : await hashNode(node, sibling);
    nodes.push(toHex(node));
    i >>>= 1;
  }
  return {
    leafIndex,
    leafHash: toHex(leafHash),
    siblings: views,
    nodes,
    computedRoot: toHex(node),
    root: node,
  };
}

/** Whether two byte strings are equal. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
