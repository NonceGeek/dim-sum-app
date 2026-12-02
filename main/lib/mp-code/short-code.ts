import { createHash, randomBytes } from "crypto";
import { MP_CODE_LENGTH, MP_CODE_PATTERN, MP_CODE_SCENE_KEY } from "./constants";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Uniform random base62 code (rejection sampling avoids modulo bias). */
export function generateShortCode(length = MP_CODE_LENGTH) {
  let code = "";
  while (code.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248 && code.length < length) code += ALPHABET[byte % 62];
    }
  }
  return code;
}

export function isShortCode(value: unknown): value is string {
  return typeof value === "string" && MP_CODE_PATTERN.test(value);
}

export function sceneForCode(code: string) {
  return `${MP_CODE_SCENE_KEY}=${code}`;
}

/** JSON with sorted keys, so equal params always produce the same string. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Identifies one (target, params, shareId, source) combination; NULL shareIds compare equal. */
export function mpCodeDedupeKey(input: {
  target: string;
  params: Record<string, unknown>;
  shareId: string | null;
  source: string;
}) {
  return createHash("sha256")
    .update(canonicalJson([input.target, input.params, input.shareId?.toLowerCase() ?? null, input.source]))
    .digest("hex");
}
