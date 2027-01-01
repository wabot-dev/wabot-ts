import { restController } from '@/feature/rest-controller/metadata'
import { runRestControllers } from '@/feature/rest-controller'
import { joinWebhookPath } from '../../webhook/joinWebhookPath'
import {
  KapsoWebhookController,
  type IKapsoChannelMessageListener,
  type IKapsoWebhookReceiver,
} from './KapsoWebhookController'

export { type IKapsoChannelMessageListener } from './KapsoWebhookController'

export class KapsoReceiver {
  private listener: IKapsoChannelMessageListener | null = null
  private leave: (() => void) | null = null

  constructor(
    private config: {
      webhookSecret?: string
      webhookPath: string
      /** Only the messages sent to this number. Without it, those of any number. */
      phoneNumberId?: string
    },
  ) {}

  listenMessage(listener: IKapsoChannelMessageListener): void {
    this.listener = listener
  }

  connect(): void {
    if (this.leave) return
    const { webhookPath, webhookSecret, phoneNumberId } = this.config
    const receiver: IKapsoWebhookReceiver = {
      webhookSecret,
      phoneNumberId,
      listener: this.listener!,
    }

    this.leave = joinWebhookPath('kapso', webhookPath, receiver, (receivers) => {
      @restController(webhookPath)
      class UniqueController extends KapsoWebhookController {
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
