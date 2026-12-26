import type { BindableResource, Config, Context, Region, ResourceDestroyer } from '../types'
import { assertJurisdiction, type Jurisdiction, needsLookup } from '../utils/jurisdiction'

export interface R2BucketState {
	name: string
	/** Absent for a bucket in no jurisdiction, and in state recorded before the option existed. */
	jurisdiction?: Jurisdiction
}

/** R2 keeps the buckets of each jurisdiction apart: without the header a request sees only those in none. */
const jurisdictionHeaders = (jurisdiction: Jurisdiction | undefined): { headers?: Record<string, string> } =>
	jurisdiction === undefined ? {} : { headers: { 'cf-r2-jurisdiction': jurisdiction } }

const listed = async (context: Context, url: string, name: string, jurisdiction: Jurisdiction | undefined): Promise<boolean> => {
	const existing = await context.client.fetch<{ buckets: { name: string }[] }>({ url, method: 'GET', ...jurisdictionHeaders(jurisdiction) })
	return existing.buckets?.some(b => b.name === name) ?? false
}

/** The filter keeps the answer under the API's page of 1000: a bucket missed here would be hidden by a new, empty one. */
const bucketLies = (context: Context, name: string, jurisdiction: Jurisdiction | undefined): Promise<boolean> =>
	listed(context, `/r2/buckets?per_page=1000&name_contains=${encodeURIComponent(name)}`, name, jurisdiction)

/** Where else a bucket may lie. FedRAMP is left out: an account without access to it gets an error, not an empty list. */
const SEARCHED: readonly (Jurisdiction | undefined)[] = [undefined, 'eu', 'us']

export class R2Bucket implements BindableResource<R2BucketState> {
	constructor(
		public readonly options: {
			name: string
			locationHint?: Region
			/** Keeps the bucket's objects inside it. Set only at creation; `locationHint` is then not sent. */
			jurisdiction?: Jurisdiction
		},
	) {}

	configureBinding(args: { config: Config; binding: string; state?: R2BucketState; env: string }): Config {
		const jurisdiction = args.state === undefined ? this.options.jurisdiction : args.state.jurisdiction
		return {
			...args.config,
			r2_buckets: [
				...args.config?.r2_buckets ?? [],
				{
					binding: args.binding,
					bucket_name: args.state?.name || this.options.name,
					...(jurisdiction === undefined ? {} : { jurisdiction }),
				},
			],
		}
	}

	getId() {
		return {
			resource: 'r2_bucket' as const,
			id: this.options.name,
		}
	}

	async apply(args: { state?: R2BucketState; context: Context; dryRun: boolean }): Promise<R2BucketState> {
		const { jurisdiction } = this.options
		let name = `${args.context.env}-${this.options.name}`
		if (args.state) {
			const { state } = args
			const what = `R2 bucket "${state.name}"`
			if (!needsLookup(jurisdiction, { what, recorded: state.jurisdiction, dryRun: args.dryRun })) return state
			// The recorded bucket is the one in no jurisdiction, even where the jurisdiction holds another of the same name.
			if (await bucketLies(args.context, state.name, undefined)) assertJurisdiction(what, jurisdiction, undefined)
			name = state.name
		}
		const result: R2BucketState = { name, ...(jurisdiction === undefined ? {} : { jurisdiction }) }

		if (args.dryRun) {
			return result
		}

		// Adopt an existing bucket instead of failing on create. On lost state a
		// blind create returns a conflict for the already-existing bucket; look
		// it up by name and adopt it (bucket contents are untouched either way).
		const exists = jurisdiction === undefined
			? listed(args.context, `/r2/buckets?per_page=1000`, name, undefined)
			: bucketLies(args.context, name, jurisdiction)
		if (await exists) {
			return result
		}
		// Cloudflare accepts the name again in another jurisdiction, and the new, empty bucket would hide the data.
		if (jurisdiction !== undefined) {
			for (const other of SEARCHED) {
				if (other !== jurisdiction && await bucketLies(args.context, name, other)) {
					assertJurisdiction(`R2 bucket "${name}"`, jurisdiction, other)
				}
			}
		}

		await args.context.client.fetch({
			url: `/r2/buckets`,
			method: 'POST',
			body: {
				name,
				...(jurisdiction === undefined ? { locationHint: this.options.locationHint } : {}),
			},
			...jurisdictionHeaders(jurisdiction),
		})
		return result
	}
}

export const R2BucketDestroyer: ResourceDestroyer<R2BucketState> = async (args): Promise<void> => {
	await args.context.client.fetch({
		url: `/r2/buckets/${args.state.name}`,
		method: 'DELETE',
		...jurisdictionHeaders(args.state.jurisdiction),
	})
}
