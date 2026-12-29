/**
 * Formats a person's name for display without changing the stored value.
 * Handles whitespace, hyphenated names, and apostrophes.
 */
export const formatDisplayName = (value: string | null | undefined): string => {
  if (!value) return ''
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase()
    .replace(/(^|[\s'-])([\p{L}])/gu, (_match, separator: string, letter: string) =>
      separator + letter.toLocaleUpperCase(),
    )
}
