/**
 * React keys for a list of texts that may repeat: the text and how many
 * times it came before, as a JSON pair, so no text can mimic another's key.
 * Stable while the list keeps its order, unlike an index.
 */
export function textKeys(texts: readonly string[]): { key: string; text: string }[] {
  const seen = new Map<string, number>()
  return texts.map((text) => {
    const n = seen.get(text) ?? 0
    seen.set(text, n + 1)
    return { key: JSON.stringify([text, n]), text }
  })
}
