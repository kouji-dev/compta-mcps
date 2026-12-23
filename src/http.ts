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

// Only for calls that are safe to repeat: every call in this project is a read.
export async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(25_000) })
    if (response.ok) return response.json()
    const wait = Number(response.headers.get('Retry-After')) || attempt
    if (attempt === 3 || !RETRYABLE.includes(response.status) || wait > MAX_WAIT_SECONDS) {
      throw new HttpError(response.status, await response.text())
    }
    await response.body?.cancel()
    await new Promise((resolve) => setTimeout(resolve, wait * 1000))
  }
}
