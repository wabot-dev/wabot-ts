import { IConstructor } from '@/core/generics'
import { IMiddleware } from '../IMiddleware'

export interface IMiddlewareMetadata {
  controllerConstructor: IConstructor<any>
  functionName: string
  middlewareConstructor: IConstructor<IMiddleware>
}

/** A middleware declared on the class itself: it runs for every endpoint. */
export interface IClassMiddlewareMetadata {
  controllerConstructor: IConstructor<any>
  middlewareConstructor: IConstructor<IMiddleware>
}
