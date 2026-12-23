export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}`)
  }
}

const RETRYABLE = [429, 502, 503, 504]
const MAX_WAIT_SECONDS = 10

// Pass attempts = 1 for a call that is not safe to repeat.
export async function fetchJson(url: string, init: RequestInit, attempts = 3): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(25_000) })
    if (response.ok) return response.json()
    const wait = Number(response.headers.get('Retry-After')) || attempt
    if (attempt >= attempts || !RETRYABLE.includes(response.status) || wait > MAX_WAIT_SECONDS) {
      throw new HttpError(response.status, await response.text())
    }
    await response.body?.cancel()
    await new Promise((resolve) => setTimeout(resolve, wait * 1000))
  }
}
