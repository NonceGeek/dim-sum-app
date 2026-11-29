// Leave room for serialization and transport before the client's 15 s timeout.
export const SEARCH_RESPONSE_BUDGET_MS = 12_000;

export class SearchDeadlineExceeded extends Error {
  constructor() { super("Search response deadline exceeded"); }
}

export function remainingSearchTime(deadline: number): number {
  const remaining = Math.floor(deadline - Date.now());
  if (remaining <= 0) throw new SearchDeadlineExceeded();
  return remaining;
}

export async function withinSearchDeadline<T>(deadline: number, work: () => Promise<T>): Promise<T> {
  const remaining = remainingSearchTime(deadline);
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SearchDeadlineExceeded()), remaining);
      }),
      Promise.resolve().then(work),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

export function semanticTransactionBudget(deadline?: number) {
  const remaining = deadline === undefined ? 12_000 : remainingSearchTime(deadline);
  if (remaining < 200) throw new SearchDeadlineExceeded();
  const maxWait = Math.min(2_000, Math.floor(remaining / 4));
  const timeout = Math.min(10_000, remaining - maxWait);
  return { maxWait, timeout, statementTimeout: Math.min(8_000, timeout - 100) };
}
