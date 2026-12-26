import type { BindableResource, Config, Context, ResourceDestroyer } from '../types'
import { assertJurisdiction, type Jurisdiction, needsLookup } from '../utils/jurisdiction'

export interface D1DatabaseState {
	id: string
	name: string
	/** Absent for a database in no jurisdiction, and in state recorded before the option existed. */
	jurisdiction?: Jurisdiction
}

/** Reads the database itself, so the answer does not depend on what the list or the state carries. */
const assertDatabaseIn = async (context: Context, database: D1DatabaseState, jurisdiction: Jurisdiction): Promise<D1DatabaseState> => {
	const actual = await context.client.fetch<{ jurisdiction?: string | null }>({ url: `/d1/database/${database.id}`, method: 'GET' })
	assertJurisdiction(`D1 database "${database.name}"`, jurisdiction, actual.jurisdiction)
	return { ...database, jurisdiction }
}

export class D1Database implements BindableResource<D1DatabaseState> {
	constructor(
		public readonly options: {
			name: string
			migrationsDir?: string
			locationHint?: string
			/** Keeps the database inside it. Set only at creation; `locationHint` is then not sent. */
			jurisdiction?: Jurisdiction
		},
	) {}

	configureBinding(args: { config: Config; binding: string; state?: D1DatabaseState; env: string }): Config {
		return {
			...args.config,
			d1_databases: [
				...args.config?.d1_databases ?? [],
				{
					binding: args.binding,
					database_name: args.state?.name || this.options.name,
					database_id: args.state?.id || this.options.name,
					migrations_dir: this.options.migrationsDir,
				},
			],
		}
	}

	getId() {
		return {
			resource: 'd1_database' as const,
			id: this.options.name,
		}
	}

	async apply(args: { state?: D1DatabaseState; context: Context; dryRun: boolean }): Promise<D1DatabaseState> {
		const { jurisdiction } = this.options
		if (args.state) {
			const { state } = args
			return needsLookup(jurisdiction, { what: `D1 database "${state.name}"`, recorded: state.jurisdiction, dryRun: args.dryRun })
				? assertDatabaseIn(args.context, state, jurisdiction)
				: state
		}
		const remoteName = `${args.context.env}-${this.options.name}`
		if (args.dryRun) {
			return {
				name: remoteName,
				id: 'dry-run-id-' + Math.random().toString(36).substring(2, 11),
			}
		}

		// Adopt an existing database instead of creating a duplicate. D1 allows
		// multiple databases with the same name, so on lost state a blind create
		// would silently spawn a second, empty DB and the binding would point at
		// it — data loss. Look it up by name first and adopt it.
		const existingDatabases = await args.context.client.fetch<{ uuid: string; name: string }[]>({
			url: `/d1/database?name=${encodeURIComponent(remoteName)}`,
			method: 'GET',
		})
		const existingDatabase = existingDatabases.find(d => d.name === remoteName)
		if (existingDatabase) {
			const adopted = { name: remoteName, id: existingDatabase.uuid }
			return jurisdiction === undefined ? adopted : assertDatabaseIn(args.context, adopted, jurisdiction)
		}

		const result = await args.context.client.fetch<{ uuid: string }>({
			url: `/d1/database`,
			method: 'POST',
			body: {
				name: remoteName,
				...(jurisdiction === undefined ? { primary_location_hint: this.options.locationHint } : { jurisdiction }),
			},
		})
		return {
			name: remoteName,
			id: result.uuid,
			...(jurisdiction === undefined ? {} : { jurisdiction }),
		}
	}
}

export const D1Destroyer: ResourceDestroyer<D1DatabaseState> = async (args): Promise<void> => {
	await args.context.client.fetch({
		url: `/d1/database/${args.state.id}`,
		method: 'DELETE',
	})
}
