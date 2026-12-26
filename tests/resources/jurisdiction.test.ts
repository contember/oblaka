import { describe, expect, spyOn, test } from 'bun:test'
import { CloudflareClient } from '../../src/client'
import { ResourceProcessor } from '../../src/commands/resource-processor'
import { Container } from '../../src/resources/container'
import { D1Database, D1Destroyer } from '../../src/resources/d1'
import { Queue } from '../../src/resources/queues'
import { R2Bucket, R2BucketDestroyer } from '../../src/resources/r2'
import { Worker } from '../../src/resources/worker'
import { Workflow } from '../../src/resources/workflow'
import type { Config } from '../../src/types'
import type { Jurisdiction } from '../../src/utils/jurisdiction'
import { mockContext } from '../helpers/mock-client'

const config: Config = {}
const EU: Jurisdiction = 'eu'

/** The requests as they go on the wire: `JSON.stringify` drops undefined fields. */
const wire = (calls: unknown): unknown => JSON.parse(JSON.stringify(calls))

describe('without a jurisdiction, requests and output are the ones of 0.0.23', () => {
	test('R2 bucket', async () => {
		const bucket = new R2Bucket({ name: 'files', locationHint: 'weur' })
		const { context, calls } = mockContext({ 'GET /r2/buckets': { buckets: [] }, 'POST /r2/buckets': {} })
		const state = await bucket.apply({ context, dryRun: false })
		expect(JSON.stringify(state)).toBe('{"name":"production-files"}')
		expect(wire(calls)).toEqual([
			{ method: 'GET', url: '/r2/buckets?per_page=1000' },
			{ method: 'POST', url: '/r2/buckets', body: { name: 'production-files', locationHint: 'weur' } },
		])
		expect(JSON.stringify(bucket.configureBinding({ config, binding: 'B', state, env: 'production' }))).toBe(
			'{"r2_buckets":[{"binding":"B","bucket_name":"production-files"}]}',
		)
	})

	test('D1 database', async () => {
		const database = new D1Database({ name: 'db', locationHint: 'weur' })
		const { context, calls } = mockContext({ 'GET /d1/database': [], 'POST /d1/database': { uuid: 'u' } })
		expect(JSON.stringify(await database.apply({ context, dryRun: false }))).toBe('{"name":"production-db","id":"u"}')
		expect(wire(calls)).toEqual([
			{ method: 'GET', url: '/d1/database?name=production-db' },
			{ method: 'POST', url: '/d1/database', body: { name: 'production-db', primary_location_hint: 'weur' } },
		])
	})

	test('queue', async () => {
		const { context, calls } = mockContext({ 'GET /queues': [], 'POST /queues': { queue_id: 'q' } })
		expect(JSON.stringify(await new Queue({ name: 'q' }).apply({ context, dryRun: false }))).toBe('{"id":"q","name":"production-q"}')
		expect(wire(calls)).toEqual([
			{ method: 'GET', url: '/queues?per_page=1000' },
			{ method: 'POST', url: '/queues', body: { queue_name: 'production-q' } },
		])
	})

	test('workflow and container write no key', () => {
		const workflow = new Workflow({ name: 'w', className: 'W' }).configureBinding({ config, binding: 'W', env: 'local' })
		expect(Object.keys(workflow.workflows?.[0] ?? {})).not.toContain('jurisdiction')
		const container = new Container({ name: 'c', className: 'C', image: 'i', maxInstances: 1, instanceType: 'basic' })
		expect(Object.keys(container.configureBinding({ config, binding: 'C', env: 'local' }).containers?.[0] ?? {})).not.toContain('constraints')
	})
})

describe('R2 bucket in a jurisdiction', () => {
	const bucket = new R2Bucket({ name: 'files', locationHint: 'weur', jurisdiction: 'eu' })
	const none = { buckets: [] }
	const found = { buckets: [{ name: 'production-files' }] }
	const near = { buckets: [{ name: 'production-files-2' }] }
	/** What each listing answers; the ones not named answer a bucket of a similar name only. */
	const account = (at: { eu?: unknown; none?: unknown; us?: unknown }) =>
		mockContext({
			'[eu] GET /r2/buckets': at.eu ?? near,
			'[us] GET /r2/buckets': at.us ?? near,
			'GET /r2/buckets': at.none ?? near,
			'[eu] POST /r2/buckets': {},
		})
	const recorded = { name: 'production-files' }
	const inside = { name: 'production-files', jurisdiction: EU }

	test('is created with the header and without a location hint', async () => {
		const { context, calls } = account({})
		const state = await bucket.apply({ context, dryRun: false })
		expect(state).toEqual(inside)
		expect(calls.map(c => c.headers?.['cf-r2-jurisdiction'])).toEqual(['eu', undefined, 'us', 'eu'])
		expect(calls[0]?.url).toBe('/r2/buckets?per_page=1000&name_contains=production-files')
		expect(wire(calls.at(-1))).toEqual({
			method: 'POST',
			url: '/r2/buckets',
			body: { name: 'production-files' },
			headers: { 'cf-r2-jurisdiction': 'eu' },
		})
		expect(bucket.configureBinding({ config, binding: 'B', state, env: 'production' }).r2_buckets).toEqual([
			{ binding: 'B', bucket_name: 'production-files', jurisdiction: 'eu' },
		])
	})

	test('is bound there before any state exists', () => {
		expect(bucket.configureBinding({ config, binding: 'B', env: 'local' }).r2_buckets?.[0]?.jurisdiction).toBe('eu')
	})

	test('is adopted when it lies there', async () => {
		const { context, calls } = account({ eu: found })
		expect(await bucket.apply({ context, dryRun: false })).toEqual(inside)
		expect(calls).toHaveLength(1)
	})

	test.each([
		{ none: found, where: 'without a jurisdiction', remedy: 'or drop `jurisdiction`' },
		{ us: found, where: 'in the jurisdiction "us"', remedy: "or set `jurisdiction: 'us'`" },
	])(
		'is not created beside one of its name $where',
		async ({ where, remedy, ...at }) => {
			const { context, calls } = account(at)
			await expect(bucket.apply({ context, dryRun: false })).rejects.toThrow(`already exists ${where}`)
			await expect(bucket.apply({ context, dryRun: false })).rejects.toThrow(remedy)
			expect(calls.some(c => c.method !== 'GET')).toBe(false)
		},
	)

	test('a state of an older version is the bucket in no jurisdiction, even beside one of its name inside', async () => {
		const { context, calls } = account({ eu: found, none: found })
		await expect(bucket.apply({ state: recorded, context, dryRun: false })).rejects.toThrow('already exists without a jurisdiction')
		expect(calls.some(c => c.method !== 'GET')).toBe(false)
	})

	test('a recorded bucket that is gone is replaced inside, adopted or created', async () => {
		const adopted = account({ eu: found })
		expect(await bucket.apply({ state: recorded, context: adopted.context, dryRun: false })).toEqual(inside)
		expect(adopted.calls.some(c => c.method === 'POST')).toBe(false)
		const created = account({ eu: none, none })
		expect(await bucket.apply({ state: recorded, context: created.context, dryRun: false })).toEqual(inside)
		expect(created.calls.at(-1)?.method).toBe('POST')
		const renamed = mockContext({ '[eu] GET /r2/buckets': none, '[us] GET /r2/buckets': none, 'GET /r2/buckets': none, '[eu] POST /r2/buckets': {} })
		await bucket.apply({ state: { name: 'its-own-name' }, context: renamed.context, dryRun: false })
		expect(renamed.calls.at(-1)?.body).toEqual({ name: 'its-own-name' })
	})

	test('a state in another jurisdiction is refused without a request, in a dry run too', async () => {
		const { context, calls } = mockContext({})
		for (const dryRun of [false, true]) {
			await expect(bucket.apply({ state: { name: 'production-files', jurisdiction: 'us' }, context, dryRun })).rejects.toThrow('"us"')
		}
		expect(calls).toHaveLength(0)
	})

	test('a dry run asks for nothing and says what it did not check', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {})
		const { context, calls } = mockContext({})
		expect(await bucket.apply({ context, dryRun: true })).toEqual(inside)
		expect(warn).not.toHaveBeenCalled()
		expect(await bucket.apply({ state: recorded, context, dryRun: true })).toEqual(recorded)
		expect(warn).toHaveBeenCalledTimes(1)
		expect(calls).toHaveLength(0)
		warn.mockRestore()
	})

	test('stays bound and deletable where it lies after the option is dropped', async () => {
		const { context, calls } = mockContext({ '[eu] DELETE /r2/buckets/production-files': {} })
		const plain = new R2Bucket({ name: 'files' })
		expect(await plain.apply({ state: inside, context, dryRun: false })).toEqual(inside)
		expect(plain.configureBinding({ config, binding: 'B', state: inside, env: 'production' }).r2_buckets?.[0]?.jurisdiction).toBe('eu')
		await R2BucketDestroyer({ state: inside, context })
		expect(calls).toHaveLength(1)
	})
})

describe.each([
	{
		kind: 'D1 database',
		resource: new D1Database({ name: 'x', locationHint: 'weur', jurisdiction: 'eu' }),
		list: 'GET /d1/database?name=',
		listed: [{ uuid: 'id', name: 'production-x' }],
		read: 'GET /d1/database/id',
		create: 'POST /d1/database',
		created: { uuid: 'id' },
		body: { name: 'production-x', jurisdiction: 'eu' },
	},
	{
		kind: 'queue',
		resource: new Queue({ name: 'x', jurisdiction: 'eu' }),
		list: 'GET /queues?per_page',
		listed: [{ queue_id: 'id', queue_name: 'production-x' }],
		read: 'GET /queues/id',
		create: 'POST /queues',
		created: { queue_id: 'id' },
		body: { queue_name: 'production-x', jurisdiction: 'eu' },
	},
])('$kind in a jurisdiction', ({ resource, list, listed, read, create, created, body }) => {
	const inside = { id: 'id', name: 'production-x', jurisdiction: EU }
	const recorded = { id: 'id', name: 'production-x' }

	test('is created there', async () => {
		const { context, calls } = mockContext({ [list]: [], [create]: created })
		expect(await resource.apply({ context, dryRun: false })).toEqual(inside)
		expect(wire(calls.at(-1))).toMatchObject({ method: 'POST', body })
		expect(JSON.stringify(calls.at(-1)?.body)).not.toContain('hint')
	})

	test('is adopted, found or recorded, only when it lies there', async () => {
		const there = mockContext({ [read]: { jurisdiction: 'eu' }, [list]: listed })
		expect(await resource.apply({ context: there.context, dryRun: false })).toEqual(inside)
		expect(await resource.apply({ state: recorded, context: there.context, dryRun: false })).toEqual(inside)
		for (const jurisdiction of [undefined, null, 'us']) {
			const { context, calls } = mockContext({ [read]: { jurisdiction }, [list]: listed })
			await expect(resource.apply({ context, dryRun: false })).rejects.toThrow('asks for "eu"')
			await expect(resource.apply({ state: recorded, context, dryRun: false })).rejects.toThrow('asks for "eu"')
			expect(calls.some(c => c.method !== 'GET')).toBe(false)
		}
	})

	test('a recorded one there is not read again, and a dry run reads nothing', async () => {
		const { context, calls } = mockContext({})
		expect(await resource.apply({ state: inside, context, dryRun: false })).toEqual(inside)
		expect(await resource.apply({ context, dryRun: true })).toMatchObject({ name: 'production-x' })
		const warn = spyOn(console, 'warn').mockImplementation(() => {})
		expect(await resource.apply({ state: recorded, context, dryRun: true })).toEqual(recorded)
		expect(warn).toHaveBeenCalledTimes(1)
		warn.mockRestore()
		expect(calls).toHaveLength(0)
	})
})

test('a D1 database is deleted by its id wherever it lies', async () => {
	const { context, calls } = mockContext({ 'DELETE /d1/database/id': {} })
	await D1Destroyer({ state: { id: 'id', name: 'x', jurisdiction: 'eu' }, context })
	expect(calls).toHaveLength(1)
})

test('a workflow and a container write theirs into the config', () => {
	const workflow = new Workflow({ name: 'w', className: 'W', jurisdiction: 'eu' }).configureBinding({ config, binding: 'W', env: 'local' })
	expect(workflow.workflows?.[0]?.jurisdiction).toBe('eu')
	const container = new Container({ name: 'c', className: 'C', image: 'i', maxInstances: 1, instanceType: 'basic', jurisdiction: 'eu' })
	expect(container.configureBinding({ config, binding: 'C', env: 'local' }).containers?.[0]?.constraints).toEqual({ jurisdiction: 'eu' })
})

describe('one resource defined twice', () => {
	const applier = { applyResource: () => Promise.resolve(undefined) }
	const generate = (first: Queue, second: Queue) =>
		new ResourceProcessor(applier, () => Promise.resolve()).process({
			env: 'local',
			definition: new Worker({
				dir: '/nonexistent',
				name: 'w',
				main: 'x.ts',
				compatibility_flags: [],
				bindings: { A: first, B: new Worker({ dir: '/nonexistent/b', name: 'b', main: 'x.ts', compatibility_flags: [], bindings: { B: second } }) },
			}),
		})

	test('is refused when the two ask for different jurisdictions, in either order', async () => {
		const plain = new Queue({ name: 'q', binding: 'producer' })
		const inEu = new Queue({ name: 'q', binding: 'consumer', jurisdiction: 'eu' })
		await expect(generate(plain, inEu)).rejects.toThrow("queue 'q' is defined more than once with a different jurisdiction")
		await expect(generate(inEu, plain)).rejects.toThrow('different jurisdiction')
		expect(await generate(plain, new Queue({ name: 'q', binding: 'consumer' }))).toHaveLength(2)
		expect(await generate(inEu, new Queue({ name: 'q', binding: 'producer', jurisdiction: 'eu' }))).toHaveLength(2)
	})
})

test('the client sends the headers a resource asks for', async () => {
	const sent: Headers[] = []
	const fetched = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
		(_url: unknown, init?: RequestInit) => {
			sent.push(new Headers(init?.headers))
			return Promise.resolve(Response.json({ success: true, result: { buckets: [{ name: 'production-files' }] } }))
		},
		{ preconnect: () => {} },
	))
	const client = new CloudflareClient({ accountId: 'a', getToken: () => Promise.resolve('t') })
	await new R2Bucket({ name: 'files', jurisdiction: 'eu' }).apply({ context: { env: 'production', client }, dryRun: false })
	expect(sent.map(headers => headers.get('cf-r2-jurisdiction'))).toEqual(['eu'])
	fetched.mockRestore()
})
