// Entry of every widget bundle: renders the widget component and connects it
// to the host. Runs inside the host's sandboxed iframe.
import { effect } from '@preact/signals'
import { h, render } from 'preact'
import { type IMcpHostContext } from './appProtocol'
import { type IWidgetTransport, setWidgetBridge, WidgetBridge, widgetState } from './bridge'

/** postMessage with the parent frame: the host, or its sandbox proxy. */
function parentTransport(): IWidgetTransport {
  return {
    post: (message) => window.parent.postMessage(message, '*'),
    listen: (listener) => {
      const onMessage = (event: MessageEvent) => {
        if (event.source === window.parent) listener(event.data)
      }
      window.addEventListener('message', onMessage)
      return () => window.removeEventListener('message', onMessage)
    },
  }
}

const appliedVariables = new Set<string>()

/** Theme, host CSS variables and fonts, applied to the document. */
function applyHostContext(context: IMcpHostContext): void {
  const root = document.documentElement
  if (context.theme) {
    root.dataset.theme = context.theme
    root.style.colorScheme = context.theme
  }
  const variables = context.styles?.variables ?? {}
  for (const name of appliedVariables) {
    if (!(name in variables)) root.style.removeProperty(name)
  }
  appliedVariables.clear()
  for (const [name, value] of Object.entries(variables)) {
    if (name.startsWith('--') && typeof value === 'string') {
      root.style.setProperty(name, value)
      appliedVariables.add(name)
    }
  }
  const fonts = context.styles?.css?.fonts
  if (fonts) {
    let style = document.getElementById('wabot-host-fonts')
    if (!style) {
      style = document.createElement('style')
      style.id = 'wabot-host-fonts'
      document.head.appendChild(style)
    }
    style.textContent = fonts
  }
}

/**
 * Report the content size so hosts with flexible containers fit the iframe
 * to it. A ResizeObserver catches layout changes (fonts, viewport); a
 * MutationObserver catches re-renders, which some engines do not report to
 * the ResizeObserver of an iframe that is not painting.
 */
function reportSize(bridge: WidgetBridge): void {
  let last = ''
  let scheduled = false
  const send = () => {
    scheduled = false
    const rect = document.documentElement.getBoundingClientRect()
    const width = Math.ceil(rect.width)
    const height = Math.ceil(rect.height)
    const key = `${width}x${height}`
    if (key === last) return
    last = key
    bridge.notify('ui/notifications/size-changed', { width, height })
  }
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    setTimeout(send, 0)
  }
  send()
  if (typeof ResizeObserver !== 'undefined') {
    const resize = new ResizeObserver(schedule)
    resize.observe(document.documentElement)
    resize.observe(document.body)
  }
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(schedule).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
  }
}

export function mountWidget(Component: (props: any) => any, appInfo: { name: string }): void {
  const bridge = new WidgetBridge(parentTransport())
  setWidgetBridge(bridge)
  const state = widgetState()
  effect(() => applyHostContext(state.hostContext.value))

  render(h(Component, {}), document.getElementById('root') ?? document.body)

  bridge
    .connect({ name: appInfo.name, version: '1.0.0' })
    .then(() => reportSize(bridge))
    .catch((error) => console.error('[wabot] widget could not connect to its host', error))
}
