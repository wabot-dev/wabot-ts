import { IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { IChannelKind } from './IChannelKind'

export interface IConnectableMetadata {
  name: string
  channels: IChannelKind[]
  controllerConstructor: IConstructor<any>
  functionName: string
}

@singleton()
export class ConnectableMetadataStore {
  private connectables = new Map<string, IConnectableMetadata>()

  save(connectable: IConnectableMetadata): void {
    const { name, channels, controllerConstructor, functionName } = connectable
    const where = `@connectable({ name: '${name}' }) in ${controllerConstructor.name}.${functionName}`
    const other = this.connectables.get(name)
    if (other) {
      throw new Error(
        `${where}: ${other.controllerConstructor.name}.${other.functionName} already has that name`,
      )
    }
    const kinds = channels.map(({ kind }) => kind)
    const repeated = kinds.find((kind, index) => kinds.indexOf(kind) !== index)
    if (repeated) throw new Error(`${where}: '${repeated}' is twice in channels`)
    this.connectables.set(name, connectable)
  }

  get(name: string): IConnectableMetadata | undefined {
    return this.connectables.get(name)
  }

  getKind(name: string, kind: string): IChannelKind | undefined {
    return this.get(name)?.channels.find((channel) => channel.kind === kind)
  }

  getAll(): IConnectableMetadata[] {
    return [...this.connectables.values()]
  }
}
