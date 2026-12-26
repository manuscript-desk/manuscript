import { checkServer } from '@ui-sdk/core/testing'
import { it } from 'vitest'

import { canvas } from './canvas-primitive.ts'

it('renders on the server', () => {
  checkServer(canvas, { value: 'card:a', items: [{ value: 'card:a', label: 'A' }] }, '<root></root>')
})
