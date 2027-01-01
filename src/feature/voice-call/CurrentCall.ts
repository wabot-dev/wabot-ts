import { injectable } from '@/core/injection'
import { IVoiceCallConnection } from './IVoiceCallConnection'

/**
 * The voice call being answered. Inject it in a mindset or a tool to know who
 * is calling, and to which number.
 */
@injectable()
export class CurrentCall {
  private current: IVoiceCallConnection | undefined

  /** @internal */
  static of(connection: IVoiceCallConnection): CurrentCall {
    const call = new CurrentCall()
    call.current = connection
    return call
  }

  /** `undefined` outside a call: a mindset may answer chats too. */
  get connection(): IVoiceCallConnection | undefined {
    return this.current
  }

  /** The call, for what only makes sense in one. Throws outside of it. */
  require(): IVoiceCallConnection {
    if (!this.current) throw new Error('There is no voice call here')
    return this.current
  }
}
