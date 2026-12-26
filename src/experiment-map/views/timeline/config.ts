import type { Density } from '@/experiment-map/app-state'
import type { LayoutOptions } from '@/experiment-map/domain/timeline-layout.ts'

const COMMON = { minMonthWidth: 48, breakWidth: 132, collapseEmptyRunOf: 3, lanePadding: 6, headerHeight: 28 }

export const LAYOUT_OPTIONS: Record<Density, LayoutOptions> = {
  compact: { ...COMMON, itemWidth: 196, itemHeight: 44, gap: 6, rowsPerLane: 4 },
  detailed: { ...COMMON, itemWidth: 248, itemHeight: 104, gap: 8, rowsPerLane: 2 },
}

export const ERA_ROW_HEIGHT = 28
export const MONTH_ROW_HEIGHT = 34
export const SEGMENT_INSET_X = 2
export const SEGMENT_INSET_Y = 3
export const SEGMENT_TALLY_MIN_WIDTH = 320
