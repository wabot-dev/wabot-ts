import { IEndPointMetadata } from './IEndPointMetadata'
import { IRestControllerMetadata } from './IRestControllerMetadata'
import { IConstructor } from '@/core/generics'
import { IClassMiddlewareMetadata, IMiddlewareMetadata } from './IMiddlewareMetadata'
import { singleton } from '@/core/injection'

function getClassHierarchy(cls: Function): Function[] {
  const classes: Function[] = []
  let proto = Object.getPrototypeOf(cls.prototype)

  while (proto && proto.constructor !== Object) {
    classes.push(proto.constructor)
    proto = Object.getPrototypeOf(proto)
  }

  return classes
}

@singleton()
export class RestControllerMetadataStore {
  private endPoints = new Map<Function, Map<string, IEndPointMetadata>>()
  private middlewares = new Map<Function, Map<string, IMiddlewareMetadata[]>>()
  private classMiddlewares = new Map<Function, IClassMiddlewareMetadata[]>()
  private restControllers = new Map<Function, IRestControllerMetadata>()

  saveControllerMetadata(controllerMetadata: IRestControllerMetadata) {
    this.restControllers.set(controllerMetadata.controllerConstructor, controllerMetadata)
  }

  saveEndPointMetadata(endPointMetadata: IEndPointMetadata) {
    let controllerEndPoints = this.endPoints.get(endPointMetadata.controllerConstructor)
    if (!controllerEndPoints) {
      this.endPoints.set(endPointMetadata.controllerConstructor, (controllerEndPoints = new Map()))
    }
    controllerEndPoints.set(endPointMetadata.functionName, endPointMetadata)
  }

  saveMiddlewareMetadata(middlewareMetadata: IMiddlewareMetadata) {
    let controllerMiddlewares = this.middlewares.get(middlewareMetadata.controllerConstructor)
    if (!controllerMiddlewares) {
      this.middlewares.set(
        middlewareMetadata.controllerConstructor,
        (controllerMiddlewares = new Map()),
      )
    }
    let methodMiddlewares = controllerMiddlewares.get(middlewareMetadata.functionName)
    if (!methodMiddlewares) {
      controllerMiddlewares.set(middlewareMetadata.functionName, (methodMiddlewares = []))
    }
    methodMiddlewares.unshift(middlewareMetadata)
  }

  saveClassMiddlewareMetadata(middlewareMetadata: IClassMiddlewareMetadata) {
    let classMiddlewares = this.classMiddlewares.get(middlewareMetadata.controllerConstructor)
    if (!classMiddlewares) {
      this.classMiddlewares.set(middlewareMetadata.controllerConstructor, (classMiddlewares = []))
    }
    // Decorators apply bottom-up: unshift keeps them in top-to-bottom order.
    classMiddlewares.unshift(middlewareMetadata)
  }

  /**
   * Middlewares declared on the class (and its base classes, base first).
   * Also read by features that mount a whole class on one route, such as
   * `@mcpServer`.
   */
  getClassMiddlewares(controllerConstructor: IConstructor<any>): IClassMiddlewareMetadata[] {
    const hierarchy = [controllerConstructor, ...getClassHierarchy(controllerConstructor)]
    return [...hierarchy].reverse().flatMap((cls) => this.classMiddlewares.get(cls) ?? [])
  }

  getAllRestControllerConstructors(): IConstructor<any>[] {
    return Array.from(this.restControllers.keys()) as IConstructor<any>[]
  }

  getControllerEndPointsInfo(controllerConstructor: IConstructor<any>) {
    const controller = this.restControllers.get(controllerConstructor)
    if (!controller) {
      throw new Error(`${controllerConstructor.name} should be decorated with @restController`)
    }

    const hierarchy = [controllerConstructor, ...getClassHierarchy(controllerConstructor)]
    const endPointsMap = new Map<string, IEndPointMetadata>()

    for (const cls of [...hierarchy].reverse()) {
      const classEndPoints = this.endPoints.get(cls)
      if (classEndPoints) {
        for (const [name, endPoint] of classEndPoints) {
          endPointsMap.set(name, endPoint)
        }
      }
    }

    if (!endPointsMap.size) {
      return []
    }

    const classMiddlewares = this.getClassMiddlewares(controllerConstructor)

    return [...endPointsMap.values()].map((endPoint) => {
      const middlewares: IMiddlewareMetadata[] = classMiddlewares.map((x) => ({
        ...x,
        functionName: endPoint.functionName,
      }))
      for (const cls of [...hierarchy].reverse()) {
        const methodMiddlewares = this.middlewares.get(cls)?.get(endPoint.functionName)
        if (methodMiddlewares) {
          middlewares.push(...methodMiddlewares)
        }
      }

      return {
        ...endPoint,
        controllerConstructor,
        middlewares,
        controller,
      }
    })
  }
}
