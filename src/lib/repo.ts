import { workspace } from './workspace/index.ts'

export function repoRoot(): string {
  return workspace().root
}
