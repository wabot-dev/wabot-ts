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

  getModelDescriptions(model: IConstructor<any>) {
    return this.descriptions.get(model) ?? []
  }
}
