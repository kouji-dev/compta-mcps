export const result = (data: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
})

export const failure = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true,
})

// Allow-list: fields that are not named here never reach the model.
export function pick(rows: unknown, keys: string[]) {
  if (!Array.isArray(rows)) throw new Error('Unexpected API response: expected a list')
  return rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])))
}
