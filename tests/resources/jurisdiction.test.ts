import { describe, expect, test } from 'bun:test'
import { Container } from '../../src/resources/container'
import { D1Database, D1Destroyer } from '../../src/resources/d1'
import { Queue } from '../../src/resources/queues'
import { R2Bucket, R2BucketDestroyer } from '../../src/resources/r2'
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

	test('is created with the header and without a location hint', async () => {
		const { context, calls } = mockContext({
			'[eu] GET /r2/buckets': { buckets: [] },
			'GET /r2/buckets': { buckets: [] },
			'[eu] POST /r2/buckets': {},
		})
		const state = await bucket.apply({ context, dryRun: false })
		expect(state).toEqual({ name: 'production-files', jurisdiction: 'eu' })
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

	test('is adopted when it lies there', async () => {
		const { context, calls } = mockContext({ '[eu] GET /r2/buckets': { buckets: [{ name: 'production-files' }] } })
		expect(await bucket.apply({ context, dryRun: false })).toEqual({ name: 'production-files', jurisdiction: 'eu' })
		expect(calls).toHaveLength(1)
	})

	test('refuses a bucket of its name outside, found or recorded, and creates nothing', async () => {
		const { context, calls } = mockContext({
			'[eu] GET /r2/buckets': { buckets: [] },
			'GET /r2/buckets': { buckets: [{ name: 'production-files' }] },
		})
		await expect(bucket.apply({ context, dryRun: false })).rejects.toThrow('already exists without a jurisdiction')
		await expect(bucket.apply({ state: { name: 'production-files' }, context, dryRun: false })).rejects.toThrow('asks for "eu"')
		await expect(bucket.apply({ state: { name: 'production-files', jurisdiction: 'us' }, context, dryRun: false })).rejects.toThrow('"us"')
		expect(calls.some(c => c.method !== 'GET')).toBe(false)
	})

	test('a state recorded before the option is completed when the bucket lies there', async () => {
		const { context } = mockContext({ '[eu] GET /r2/buckets': { buckets: [{ name: 'production-files' }] } })
		expect(await bucket.apply({ state: { name: 'production-files' }, context, dryRun: false })).toEqual({
			name: 'production-files',
			jurisdiction: 'eu',
		})
	})

	test('stays bound and deletable where it lies after the option is dropped', async () => {
		const state = { name: 'production-files', jurisdiction: EU }
		const { context, calls } = mockContext({ '[eu] DELETE /r2/buckets/production-files': {} })
		const plain = new R2Bucket({ name: 'files' })
		expect(await plain.apply({ state, context, dryRun: false })).toEqual(state)
		expect(plain.configureBinding({ config, binding: 'B', state, env: 'production' }).r2_buckets?.[0]?.jurisdiction).toBe('eu')
		await R2BucketDestroyer({ state, context })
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
