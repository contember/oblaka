/** Where Cloudflare guarantees a resource stays. It is chosen when the resource is created and never changes. */
export type Jurisdiction = 'eu' | 'us' | 'fedramp'

/** Refuse a resource that lies elsewhere than its definition asks: the only way there is a new resource. */
export const assertJurisdiction = (what: string, requested: Jurisdiction, actual: string | null | undefined): void => {
	if (actual === requested) return
	throw new Error(
		`${what} already exists ${
			actual ? `in the jurisdiction "${actual}"` : 'without a jurisdiction'
		}, but its definition asks for "${requested}". Cloudflare cannot change it; give the resource another name, or drop \`jurisdiction\``,
	)
}
