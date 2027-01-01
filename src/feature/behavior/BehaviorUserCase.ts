import { description } from '@/core/description'
import { isArray, isNotEmpty, isOptional, isString, maxLength } from '@/core/validation'
import { type IBehaviorCase } from './behaviorTests'

/** A case that a user adds to the tests of their behavior. Use it in the request of your page. */
export class BehaviorUserCase implements IBehaviorCase {
  @isNotEmpty()
  @maxLength(100)
  @description('Name of the case')
  name!: string

  @isNotEmpty()
  @maxLength(2000)
  @description('Who calls and what they want')
  caller!: string

  @isOptional()
  @maxLength(1000)
  @description('What must have happened')
  expect?: string

  @isOptional()
  @isArray({ maxLength: 20 })
  @isString()
  @description('Names of the tools that must run')
  calls?: string[]

  @isOptional()
  @isArray({ maxLength: 20 })
  @isString()
  @description('Names of the tools that must not be tried')
  neverCalls?: string[]
}
