import { type IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { type IMcpServerConfig } from './IMcpServerConfig'

export interface IMcpServerMetadata {
  constructor: IConstructor<any>
  config: IMcpServerConfig
}

/** Registry of `@mcpServer` classes. */
@singleton()
export class McpServerMetadataStore {
  private readonly servers = new Map<Function, IMcpServerMetadata>()

  saveServerMetadata(metadata: IMcpServerMetadata): void {
    this.servers.set(metadata.constructor, metadata)
  }

  getServerMetadata(ctor: IConstructor<any>): IMcpServerMetadata {
    const metadata = this.servers.get(ctor)
    if (!metadata) {
      throw new Error(`${ctor.name} should be decorated with @mcpServer`)
    }
    return metadata
  }

  getAllMcpServerConstructors(): IConstructor<any>[] {
    return [...this.servers.keys()] as IConstructor<any>[]
  }
}
