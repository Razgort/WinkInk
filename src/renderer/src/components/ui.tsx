import type { ChangeEvent, ReactElement, ReactNode } from 'react'

/** Small, unstyled-on-purpose building blocks shared by the settings views. */

export function Card({
  children,
  className = ''
}: {
  children: ReactNode
  className?: string
}): ReactElement {
  return (
    <div className={`rounded-xl border border-ink-700 bg-ink-850 ${className}`}>{children}</div>
  )
}

export function Section({
  title,
  description,
  children,
  action
}: {
  title: string
  description?: string
  children: ReactNode
  action?: ReactNode
}): ReactElement {
  return (
    <Card className="overflow-hidden">
      <header className="flex items-start justify-between gap-4 border-b border-ink-700 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-ink-100">{title}</h2>
          {description && <p className="mt-1 max-w-prose text-xs text-ink-300">{description}</p>}
        </div>
        {action}
      </header>
      <div className="divide-y divide-ink-700/70">{children}</div>
    </Card>
  )
}

export function Row({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: ReactNode
}): ReactElement {
  return (
    <div className="flex items-center justify-between gap-6 px-5 py-3.5">
      <div className="min-w-0">
        <div className="text-[13px] text-ink-100">{label}</div>
        {hint && <div className="mt-0.5 max-w-prose text-xs text-ink-300">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function Toggle({
  checked,
  onChange,
  disabled = false
}: {
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 rounded-full transition-colors disabled:opacity-40 ${
        checked ? 'bg-accent-500' : 'bg-ink-600'
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-[left] ${
          checked ? 'left-[22px]' : 'left-0.5'
        }`}
      />
    </button>
  )
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  disabled = false
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}): ReactElement {
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(event: ChangeEvent<HTMLSelectElement>) => onChange(event.target.value as T)}
      className="min-w-[180px] rounded-lg border border-ink-600 bg-ink-800 px-3 py-1.5 text-[13px] disabled:opacity-40"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

export function NumberField({
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  suffix?: string
}): ReactElement {
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const parsed = Number(event.target.value)
          if (!Number.isNaN(parsed)) onChange(parsed)
        }}
        className="w-24 rounded-lg border border-ink-600 bg-ink-800 px-3 py-1.5 text-right text-[13px]"
      />
      {suffix && <span className="text-xs text-ink-300">{suffix}</span>}
    </div>
  )
}

export function TextField({
  value,
  onChange,
  placeholder,
  multiline = false
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  multiline?: boolean
}): ReactElement {
  const shared =
    'w-full rounded-lg border border-ink-600 bg-ink-800 px-3 py-2 text-[13px] placeholder:text-ink-500'
  return multiline ? (
    <textarea
      value={value}
      placeholder={placeholder}
      rows={4}
      onChange={(event) => onChange(event.target.value)}
      className={`${shared} resize-y`}
    />
  ) : (
    <input
      type="text"
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      className={shared}
    />
  )
}

export function Button({
  children,
  onClick,
  variant = 'default',
  disabled = false,
  size = 'md'
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'danger' | 'ghost'
  disabled?: boolean
  size?: 'sm' | 'md'
}): ReactElement {
  const variants: Record<string, string> = {
    default: 'border border-ink-600 bg-ink-800 hover:border-ink-500',
    primary: 'bg-accent-500 hover:bg-accent-400 text-white',
    danger: 'border border-live-500/50 text-live-500 hover:bg-live-500/10',
    ghost: 'text-ink-300 hover:text-ink-100'
  }
  const sizes: Record<string, string> = {
    sm: 'px-2.5 py-1 text-xs',
    md: 'px-3.5 py-1.5 text-[13px]'
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${variants[variant]} ${sizes[size]}`}
    >
      {children}
    </button>
  )
}

export function Badge({
  children,
  tone = 'neutral'
}: {
  children: ReactNode
  tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'accent'
}): ReactElement {
  const tones: Record<string, string> = {
    neutral: 'bg-ink-700 text-ink-200',
    good: 'bg-good-500/15 text-good-500',
    warn: 'bg-warn-500/15 text-warn-500',
    bad: 'bg-live-500/15 text-live-500',
    accent: 'bg-accent-500/15 text-accent-300'
  }
  return (
    <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium tracking-wide ${tones[tone]}`}>
      {children}
    </span>
  )
}

export function ProgressBar({ value }: { value: number }): ReactElement {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)))
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-700">
      <div
        className="h-full rounded-full bg-accent-500 transition-[width] duration-150"
        style={{ width: `${percent}%` }}
      />
    </div>
  )
}

export function EmptyState({
  title,
  hint,
  action
}: {
  title: string
  hint?: string
  action?: ReactNode
}): ReactElement {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
      <p className="text-sm text-ink-200">{title}</p>
      {hint && <p className="max-w-sm text-xs text-ink-300">{hint}</p>}
      {action}
    </div>
  )
}
