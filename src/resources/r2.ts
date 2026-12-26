import type { BindableResource, Config, Context, Region, ResourceDestroyer } from '../types'
import { assertJurisdiction, type Jurisdiction } from '../utils/jurisdiction'

export interface R2BucketState {
	name: string
	/** Absent for a bucket in no jurisdiction, and in state recorded before the option existed. */
	jurisdiction?: Jurisdiction
}

/** R2 keeps the buckets of each jurisdiction apart: without the header a request sees only those in none. */
const jurisdictionHeaders = (jurisdiction: Jurisdiction | undefined): { headers?: Record<string, string> } =>
	jurisdiction === undefined ? {} : { headers: { 'cf-r2-jurisdiction': jurisdiction } }

const bucketExists = async (context: Context, name: string, jurisdiction: Jurisdiction | undefined): Promise<boolean> => {
	const existing = await context.client.fetch<{ buckets: { name: string }[] }>({
		url: `/r2/buckets?per_page=1000`,
		method: 'GET',
		...jurisdictionHeaders(jurisdiction),
	})
	return existing.buckets?.some(b => b.name === name) ?? false
}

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
		if (args.state) {
			if (jurisdiction === undefined || args.state.jurisdiction === jurisdiction || args.dryRun) return args.state
			const inside = args.state.jurisdiction === undefined && await bucketExists(args.context, args.state.name, jurisdiction)
			assertJurisdiction(`R2 bucket "${args.state.name}"`, jurisdiction, inside ? jurisdiction : args.state.jurisdiction)
			return { ...args.state, jurisdiction }
		}
		const remoteName = `${args.context.env}-${this.options.name}`
		const state: R2BucketState = { name: remoteName, ...(jurisdiction === undefined ? {} : { jurisdiction }) }

		if (args.dryRun) {
			return state
		}

		// Adopt an existing bucket instead of failing on create. On lost state a
		// blind create returns a conflict for the already-existing bucket; look
		// it up by name and adopt it (bucket contents are untouched either way).
		if (await bucketExists(args.context, remoteName, jurisdiction)) {
			return state
		}
		// A bucket of this name outside the jurisdiction holds data a new, empty one would hide.
		if (jurisdiction !== undefined && await bucketExists(args.context, remoteName, undefined)) {
			assertJurisdiction(`R2 bucket "${remoteName}"`, jurisdiction, undefined)
		}

		await args.context.client.fetch({
			url: `/r2/buckets`,
			method: 'POST',
			body: {
				name: remoteName,
				...(jurisdiction === undefined ? { locationHint: this.options.locationHint } : {}),
			},
			...jurisdictionHeaders(jurisdiction),
		})
		return state
	}
}

export const R2BucketDestroyer: ResourceDestroyer<R2BucketState> = async (args): Promise<void> => {
	await args.context.client.fetch({
		url: `/r2/buckets/${args.state.name}`,
		method: 'DELETE',
		...jurisdictionHeaders(args.state.jurisdiction),
	})
}
