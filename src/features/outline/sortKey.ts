const BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz";

function base36Index(ch: string | undefined): number {
  if (!ch) return 0;
  const idx = BASE36.indexOf(ch.toLowerCase());
  return idx >= 0 ? idx : 0;
}

function midpoint(a: string, b: string): string {
  let out = "";
  let i = 0;
  while (i < 64) {
    const da = i < a.length ? base36Index(a[i]) : 0;
    const db = i < b.length ? base36Index(b[i]) : 36;
    if (db > da + 1) {
      const mid = Math.floor((da + db) / 2);
      return out + BASE36[mid]!;
    }
    out += BASE36[da]!;
    i += 1;
  }
  return `${a}n`;
}

/**
 * Computes a lexicographically ordered base-36 sort key strictly between `prev` and `next`,
 * matching `crates/novel-core/src/crud.rs::fractional_key_between`.
 */
export function fractionalKeyBetween(
  prev: string | null,
  next: string | null
): string {
  if (!prev && !next) return "n";
  if (prev && !next) {
    const last = base36Index(prev[prev.length - 1]);
    if (last < 35) {
      const step = last < 34 ? Math.min(35, Math.floor((last + 35) / 2) + 1) : 35;
      return prev.slice(0, -1) + BASE36[step]!;
    }
    return `${prev}n`;
  }
  if (!prev && next) {
    return midpoint("", next);
  }
  if (prev! >= next!) {
    return `${prev!}n`;
  }
  return midpoint(prev!, next!);
}
