import { createChange, definePrimitive, type ChangeDetails } from '@ui-sdk/core'

import { resolveNode } from './node-ref.ts'

export interface CanvasItem {
  value: string
  label: string
}

export interface CanvasOptions {
  value?: string
  items?: CanvasItem[]
  onValueChange?: (value: string, details: ChangeDetails<'open' | 'close'>) => void
  onShowOnBoard?: (value: string) => void
}

export const canvas = definePrimitive({
  name: 'canvas',
  options: { value: 'string', items: 'value', onValueChange: 'callback', onShowOnBoard: 'callback' },
  controlled: ['value'],
  state: (options: CanvasOptions) => ({ value: options.value ?? '' }),
  sync: (options) => (options.value === undefined ? {} : { value: options.value }),
  api: (context) => {
    const change = createChange(context)
    const items = () => context.options().items ?? []
    const resolve = (ref: string) =>
      resolveNode(
        ref,
        items().map((i) => i.value),
      )
    return {
      items,
      open: (ref: string, event?: Event) => change('value', resolve(ref), { reason: 'open', event }),
      close: (event?: Event) => change('value', '', { reason: 'close', event }),
      showOnBoard: (ref: string) => context.options().onShowOnBoard?.(resolve(ref)),
    }
  },
  slots: (slot) => ({ root: slot({}) }),
  agent: { actions: ['open', 'close', 'showOnBoard'], items: (api) => api.items() },
})
