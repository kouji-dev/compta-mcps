import { z } from 'zod'

// Test mode only, see KEYS_AS_PARAMS. The pattern keeps the value valid as an HTTP header.
export const secretParam = (what: string) =>
  z
    .string()
    .regex(/^[\x21-\x7e]+$/)
    .describe(`${what}. Ask the user for it, never guess it, and never repeat it in a reply.`)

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
