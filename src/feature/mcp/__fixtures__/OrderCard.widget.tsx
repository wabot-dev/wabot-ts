import { defineWidget, useHostContext, useToolResult, useWidget } from '@/ui/client'

interface IOrder {
  id: string
  total: number
}

function OrderCard() {
  const result = useToolResult<IOrder>()
  const host = useHostContext()
  const widget = useWidget()
  if (!result) return <p>Loading order…</p>
  const order = result.structuredContent!
  return (
    <section data-theme={host.theme}>
      <h2>Order {order.id}</h2>
      <p>Total: {order.total}</p>
      <button onClick={() => widget.callTool('refreshOrder', { id: order.id })}>Refresh</button>
    </section>
  )
}

export default defineWidget(OrderCard, {
  title: 'Order card',
  description: 'Shows one order',
  csp: { connectDomains: ['https://api.shop.test'] },
  permissions: { clipboardWrite: true },
  prefersBorder: true,
})
