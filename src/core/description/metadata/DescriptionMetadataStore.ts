import { IConstructor } from '@/core/generics'
import { IDescriptionMetadata } from './IDescriptionMetadata'
import { singleton } from '@/core/injection'

@singleton()
export class DescriptionMetadataStore {
  private descriptions = new Map<Function, IDescriptionMetadata[]>()

  saveDescriptionMetadata(metadata: IDescriptionMetadata) {
    let ctorDescriptions = this.descriptions.get(metadata.constructor)
    if (!ctorDescriptions) {
      this.descriptions.set(metadata.constructor, (ctorDescriptions = []))
    }
    // Members are decorated in declaration order; keep it, so tools and
    // their parameters reach the model (and MCP clients) as written.
    ctorDescriptions.push(metadata)
  }

  /**
   * The descriptions of a class and of the classes it extends, as validators
   * are inherited: `UpdateArgs extends CreateArgs` keeps its parent's. A
   * property the subclass describes again takes its new description, in the
   * place the parent declared it.
   */
  getModelDescriptions(model: IConstructor<any>): IDescriptionMetadata[] {
    const chain: Function[] = []
    for (let ctor: any = model; ctor && ctor !== Object && ctor !== Function.prototype;) {
      chain.unshift(ctor)
      ctor = Object.getPrototypeOf(ctor.prototype)?.constructor
    }
    if (chain.length === 1) return this.descriptions.get(model) ?? []
    const byProperty = new Map<string, IDescriptionMetadata>()
    for (const ctor of chain) {
      for (const metadata of this.descriptions.get(ctor) ?? []) {
        byProperty.set(metadata.propertyName, metadata)
      }
    }
    return [...byProperty.values()]
  }
}
