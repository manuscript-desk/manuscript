import { Meta } from '@/experiment-map/components/experiment-meta'
import type { Spec } from '@/experiment-map/canvas/types.ts'

function formatTimeout(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600} h`
  if (seconds % 60 === 0) return `${seconds / 60} min`
  return `${seconds} s`
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'USD' }).format(value)
}

export function SpecList({ spec, hash }: { spec: Spec; hash?: string }) {
  return (
    <dl className="flex flex-col gap-1.5">
      <Meta label="Repo">{spec.repo}</Meta>
      <Meta label="Step">{spec.step}</Meta>
      <Meta label="Args">
        {spec.args.length ? <code className="font-mono text-xs break-words">{spec.args.join(' ')}</code> : <span className="text-muted-foreground">None</span>}
      </Meta>
      <Meta label="View">{spec.view}</Meta>
      <Meta label="Feature">{spec.feature}</Meta>
      <Meta label="Arm">{spec.arm}</Meta>
      <Meta label="Seeds">
        <span className="tabular">{spec.seeds.join(', ')}</span>
      </Meta>
      <Meta label="GPU">{spec.gpu}</Meta>
      <Meta label="Timeout">
        <span className="tabular">{formatTimeout(spec.timeout_s)}</span>
      </Meta>
      <Meta label="Cost estimate">
        <span className="tabular">{formatUsd(spec.cost_estimate_usd)}</span>
      </Meta>
      <Meta label="Kill rule">{spec.kill_rule}</Meta>
      <Meta label="Protocol sha">
        <code className="font-mono text-xs">{spec.protocol_sha}</code>
      </Meta>
      {hash && (
        <Meta label="Spec hash">
          <code className="font-mono text-xs break-all">{hash}</code>
        </Meta>
      )}
    </dl>
  )
}
