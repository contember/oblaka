/** Where Cloudflare guarantees a resource stays. For stored data it is chosen at creation and never changes. */
export type Jurisdiction = 'eu' | 'us' | 'fedramp'

/** Refuse a resource that lies elsewhere than its definition asks: the only way there is a new resource. */
export const assertJurisdiction = (what: string, requested: Jurisdiction, actual: string | null | undefined): void => {
	if (actual === requested) return
	const [where, remedy] = actual
		? [`in the jurisdiction "${actual}"`, `set \`jurisdiction: '${actual}'\``]
		: ['without a jurisdiction', 'drop `jurisdiction`']
	throw new Error(
		`${what} already exists ${where}, but its definition asks for "${requested}". Cloudflare cannot change it; give the resource another name, or ${remedy}`,
	)
}

/**
 * Whether a recorded resource must be looked up before it is used: the state of an older version says nothing about the
 * jurisdiction its definition now asks for. A dry run looks nothing up, so it says what it left open.
 */
export const needsLookup = (
	requested: Jurisdiction | undefined,
	{ what, recorded, dryRun }: { what: string; recorded: Jurisdiction | undefined; dryRun: boolean },
): requested is Jurisdiction => {
	if (requested === undefined || recorded === requested) return false
	if (recorded !== undefined) assertJurisdiction(what, requested, recorded)
	if (!dryRun) return true
	console.warn(`[DRY RUN] ${what} was not checked: the deploy fails if it lies outside the jurisdiction "${requested}"`)
	return false
}

/** The jurisdiction a definition asks for, read structurally: a checkout may bring its own copy of the classes. */
export const requestedJurisdiction = (resource: object): unknown => {
	const options: unknown = Reflect.get(resource, 'options')
	return typeof options === 'object' && options !== null ? Reflect.get(options, 'jurisdiction') : undefined
}
