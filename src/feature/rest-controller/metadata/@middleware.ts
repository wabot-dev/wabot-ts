import { container } from '@/core/injection'
import { RestControllerMetadataStore } from './RestControllerMetadataStore'
import { IConstructor } from '@/core/generics'
import { IMiddleware } from '../IMiddleware'

/**
 * Run a middleware before an endpoint. On a method it guards that endpoint;
 * on a class it guards every endpoint of the class (and, on an `@mcpServer`,
 * every request to the MCP endpoint). Class-level middlewares run before
 * method-level ones, each group top to bottom.
 */
export function middleware(middlewareConstructor: IConstructor<IMiddleware>) {
  return function (target: object, propertyKey?: string | symbol) {
    const store = container.resolve(RestControllerMetadataStore)
    if (propertyKey === undefined) {
      store.saveClassMiddlewareMetadata({
        controllerConstructor: target as IConstructor<any>,
        middlewareConstructor,
      })
      return
    }
    store.saveMiddlewareMetadata({
      controllerConstructor: target.constructor as any,
      functionName: propertyKey.toString(),
      middlewareConstructor: middlewareConstructor,
    })
  }
}
