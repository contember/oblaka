import type { Container, DurableObject, Worker } from '../../resources'
import type { AnyBindable, ResourceKind } from '../../types'

type MaybeBindable = AnyBindable | false | null | undefined

// By resource kind, not `instanceof`: a resource built with another copy of oblaka (an application and its provider
// each installing their own) is an instance of a different class.
const isResourceKind = (binding: MaybeBindable, kind: ResourceKind): boolean => !!binding && 'getId' in binding && binding.getId().resource === kind

export const isWorker = (binding: MaybeBindable): binding is Worker => isResourceKind(binding, 'worker')

export const isDurableObject = (binding: MaybeBindable): binding is DurableObject => isResourceKind(binding, 'durable_object')

export const isContainer = (binding: MaybeBindable): binding is Container => isResourceKind(binding, 'container')
