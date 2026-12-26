import { createParts } from '@ui-sdk/react/primitive'

import { canvas } from '@/experiment-map/canvas/canvas-primitive'

export const { Root: CanvasRegion } = createParts(canvas, { root: 'section' })
