import { restController } from '@/feature/rest-controller/metadata'
import { runRestControllers } from '@/feature/rest-controller'
import { joinWebhookPath } from '../../webhook/joinWebhookPath'
import {
  WasenderWebhookController,
  type IWasenderChannelMessageListener,
  type IWasenderWebhookReceiver,
} from './WasenderWebhookController'

export { type IWasenderChannelMessageListener } from './WasenderWebhookController'

export class WasenderReceiver {
  private listener: IWasenderChannelMessageListener | null = null
  private leave: (() => void) | null = null

  constructor(private config: { webhookSecret: string; webhookPath: string }) {}

  listenMessage(listener: IWasenderChannelMessageListener): void {
    this.listener = listener
  }

  connect(): void {
    if (this.leave) return
    const { webhookPath, webhookSecret } = this.config
    const receiver: IWasenderWebhookReceiver = { webhookSecret, listener: this.listener! }

    this.leave = joinWebhookPath('wasender', webhookPath, receiver, (receivers) => {
      @restController(webhookPath)
      class UniqueController extends WasenderWebhookController {
        constructor() {
          super(receivers)
        }
      }

      runRestControllers([UniqueController])
    })
  }

  disconnect(): void {
    this.leave?.()
    this.leave = null
  }
}
