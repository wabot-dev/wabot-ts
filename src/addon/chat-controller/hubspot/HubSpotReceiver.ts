import { restController } from '@/feature/rest-controller/metadata'
import { runRestControllers } from '@/feature/rest-controller'

import { joinWebhookPath } from '../webhook/joinWebhookPath'
import { HubSpotChannelConfig } from './HubSpotChannelConfig'
import {
  HubSpotWebhookController,
  IHubSpotMessageListener,
  IHubSpotWebhookReceiver,
} from './HubSpotWebhookController'

export class HubSpotReceiver {
  private listener: IHubSpotMessageListener | null = null
  private leave: (() => void) | null = null

  constructor(private config: HubSpotChannelConfig) {}

  listenMessage(listener: IHubSpotMessageListener): void {
    this.listener = listener
  }

  connect(): void {
    if (this.leave) return
    const listener = this.listener
    if (!listener) {
      throw new Error('HubSpotReceiver.connect() called before listenMessage()')
    }
    const { webhookPath, webhookSecret, accessToken, channelName } = this.config
    const receiver: IHubSpotWebhookReceiver = { webhookSecret, accessToken, listener, channelName }

    this.leave = joinWebhookPath('hubspot', webhookPath, receiver, (receivers) => {
      @restController(webhookPath)
      class UniqueController extends HubSpotWebhookController {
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
