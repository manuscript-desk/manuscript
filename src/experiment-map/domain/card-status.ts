import type { CardStatus } from '../canvas/types.ts'
import { STATUS } from './experiments.ts'

export interface StatusText {
  label: string
  meaning: string
}

export const CARD_STATUS_TEXT: Record<CardStatus, StatusText> = {
  idea: { label: 'Idea', meaning: 'No spec yet.' },
  proposed: { label: 'Waiting for approval', meaning: 'Spec ready.' },
  approved: { label: 'Approved', meaning: 'Ready to launch.' },
  running: { label: 'Running', meaning: 'At least one run has not finished.' },
  ...STATUS,
  open: { label: 'Open', meaning: 'Results are in. No verdict yet.' },
}
