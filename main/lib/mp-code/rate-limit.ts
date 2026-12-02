/**
 * Fixed-window counter per key, in process memory. Best effort: each server
 * instance counts separately, which is enough to stop one client from minting
 * unbounded tracked codes or hammering WeChat.
 */
export function createWindowLimiter({ limit, windowMs, maxKeys = 10_000 }: { limit: number; windowMs: number; maxKeys?: number }) {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    /** Counts one hit; returns false once the key exceeded `limit` in the current window. */
    hit(key: string, now = Date.now()) {
      let entry = windows.get(key);
      if (!entry || now - entry.start >= windowMs) {
        if (!entry && windows.size >= maxKeys) {
          for (const [k, v] of windows) if (now - v.start >= windowMs) windows.delete(k);
          if (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string);
        }
        entry = { start: now, count: 0 };
        windows.set(key, entry);
      }
      entry.count++;
      return entry.count <= limit;
    },
  };
}
