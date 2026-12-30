/**
 * A `Storage` that a test can make refuse every write, or fill up as a browser's quota does:
 * the quota counts keys and values in characters, `fillUpTo(free)` leaves exactly `free`
 * characters, so that a small value still fits and a larger one is refused.
 */
export class CappedStorage implements Storage {
  private readonly map = new Map<string, string>();
  refuseWrites = false;
  cap = Number.POSITIVE_INFINITY;
  /** Refuses a write to any key that starts with this, and no other: a good probe, then a refused entry. */
  refuseKeyPrefix: string | null = null;

  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  keysWith(prefix: string): string[] {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }

  private used(except?: string): number {
    let total = 0;
    for (const [key, value] of this.map) if (key !== except) total += key.length + value.length;
    return total;
  }

  /** Fills the storage with one junk entry so that `free` characters are left. */
  fillUpTo(free: number): void {
    this.cap = Number.POSITIVE_INFINITY;
    this.map.set("junk", "x".repeat(1_000));
    this.cap = this.used() + free;
  }

  setItem(key: string, value: string): void {
    if (this.refuseKeyPrefix !== null && key.startsWith(this.refuseKeyPrefix))
      throw new DOMException("quota", "QuotaExceededError");
    if (this.refuseWrites) throw new DOMException("quota", "QuotaExceededError");
    if (this.used(key) + key.length + String(value).length > this.cap)
      throw new DOMException("quota", "QuotaExceededError");
    this.map.set(key, String(value));
  }
}
