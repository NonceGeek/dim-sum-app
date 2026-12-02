import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { generateShortCode, mpCodeDedupeKey } from "./short-code";

type Db = Pick<typeof prisma, "mp_codes">;

export type MpCodeInput = {
  target: string;
  params: Record<string, unknown>;
  shareId: string | null;
  source: string;
};

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Returns the short code for this combination, creating it once. */
export async function getOrCreateMpCode(input: MpCodeInput, db: Db = prisma): Promise<string> {
  const dedupeKey = mpCodeDedupeKey(input);
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await db.mp_codes.findUnique({ where: { dedupe_key: dedupeKey }, select: { code: true } });
    if (existing) return existing.code;
    try {
      const created = await db.mp_codes.create({
        data: {
          code: generateShortCode(),
          target: input.target,
          params: input.params as Prisma.InputJsonValue,
          share_id: input.shareId,
          source: input.source,
          dedupe_key: dedupeKey,
        },
        select: { code: true },
      });
      return created.code;
    } catch (error) {
      // A concurrent request created the same combination, or (rarely) the random code collided.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error("Failed to allocate miniprogram short code");
}

export async function findMpCode(code: string, db: Db = prisma) {
  return db.mp_codes.findUnique({
    where: { code },
    select: { code: true, target: true, params: true, share_id: true, source: true },
  });
}
