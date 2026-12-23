export const result = (source: 'mock' | 'live', data: unknown) => ({
  content: [
    {
      type: 'text' as const,
      text: JSON.stringify({
        source: source === 'mock' ? 'MOCK: invented data, not a real company' : 'live',
        data,
      }),
    },
  ],
})

export const failure = (message: string) => ({
  content: [{ type: 'text' as const, text: message }],
  isError: true,
})
