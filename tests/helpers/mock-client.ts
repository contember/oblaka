import type { Context } from '../../src/types'

/**
 * Builds a Context whose client.fetch is backed by a lookup table keyed by
 * `"<METHOD> <url>"`. Exact matches win; otherwise the first key that is a
 * prefix of the request matches. Every call is recorded in `calls` so tests can
 * assert that, e.g., adopt-on-conflict skipped the create POST. A request with an
 * R2 jurisdiction header is looked up under `"[eu] <METHOD> <url>"`.
 */
export function mockContext(handlers: Record<string, unknown>, env = 'production') {
	const calls: { method: string; url: string; body?: unknown; headers?: Record<string, string> }[] = []
	const client = {
		async fetch({ method, url, body, headers }: { method: string; url: string; body?: unknown; headers?: Record<string, string> }) {
			calls.push({ method, url, body, headers })
			const jurisdiction = headers?.['cf-r2-jurisdiction']
			const signature = `${jurisdiction === undefined ? '' : `[${jurisdiction}] `}${method} ${url}`
			if (signature in handlers) {
				return handlers[signature]
			}
			const prefix = Object.keys(handlers).find(key => signature.startsWith(key))
			if (prefix !== undefined) {
				return handlers[prefix]
			}
			throw new Error(`unexpected request: ${signature}`)
		},
	}
	return { context: { env, client: client as unknown as Context['client'] } satisfies Context, calls }
}
