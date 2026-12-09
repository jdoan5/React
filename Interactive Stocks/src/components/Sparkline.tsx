import { buildChart } from '../lib/transform'

interface Props {
  values: number[]
  color: string
  /** Spoken description, e.g. "1-month trend: up 4.2%". Without one the sparkline is decorative. */
  label?: string
  width?: number
  height?: number
}

export function Sparkline({ values, color, label, width = 72, height = 28 }: Props) {
  if (values.length < 2) return <svg width={width} height={height} aria-hidden />
  const { line } = buildChart(values, width, height)
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="spark"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {label ? <title>{label}</title> : null}
      <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
