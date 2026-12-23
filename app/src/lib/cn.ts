/** A class value: a string, or a falsy value that is skipped. */
export type ClassValue = string | false | null | undefined | 0;

/** Joins class names, skipping falsy values. */
export function cn(...values: ClassValue[]): string {
  let out = "";
  for (const value of values) {
    if (value) out = out ? `${out} ${value}` : value;
  }
  return out;
}
