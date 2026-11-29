/** Keep the original suggestion order when changing the selected primary. */
export function primarySuggestionTerms(
  defaultTerm: string | undefined,
  suggestions: string[],
  selectedTerm = "",
): string[] {
  const terms = Array.from(new Set([
    ...(defaultTerm ? [defaultTerm] : []),
    ...suggestions,
  ])).slice(0, 6);

  // A shared URL can select a term outside the initial six. Keep it visible
  // at the end without moving the other suggestions to different positions.
  return selectedTerm && !terms.includes(selectedTerm)
    ? [...terms.slice(0, 5), selectedTerm]
    : terms;
}
