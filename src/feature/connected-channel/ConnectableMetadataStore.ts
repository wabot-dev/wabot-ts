import { IConstructor } from '@/core/generics'
import { singleton } from '@/core/injection'
import { IConnectableKind, isVoiceKind, IUnavailableMessage } from './IChannelKind'

export interface IConnectableMetadata {
  name: string
  channels: IConnectableKind[]
  controllerConstructor: IConstructor<any>
  functionName: string
  maxSeconds?: number
  unavailable?: IUnavailableMessage
}

@singleton()
export class ConnectableMetadataStore {
  private connectables = new Map<string, IConnectableMetadata>()

  save(connectable: IConnectableMetadata): void {
    const { name, channels, controllerConstructor, functionName } = connectable
    const { maxSeconds, unavailable } = connectable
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
    const voice = channels.filter(isVoiceKind).length
    if (voice > 0 && voice < channels.length) {
      throw new Error(`${where}: calls and messages need a method each, and so a @connectable each`)
    }
    if (maxSeconds !== undefined && !(maxSeconds > 0)) {
      throw new Error(`${where}: maxSeconds must be more than 0`)
    }
    if (unavailable && !/^[a-z]{2,3}-[A-Z0-9]{2,3}$/.test(unavailable.language)) {
      throw new Error(
        `${where}: '${unavailable.language}' is no language with its region, like 'es-MX'`,
      )
    }
    this.connectables.set(name, connectable)
  }

  get(name: string): IConnectableMetadata | undefined {
    return this.connectables.get(name)
  }

  getKind(name: string, kind: string): IConnectableKind | undefined {
    return this.get(name)?.channels.find((channel) => channel.kind === kind)
  }

  getAll(): IConnectableMetadata[] {
    return [...this.connectables.values()]
  }
}
