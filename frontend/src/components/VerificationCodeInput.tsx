import { useRef, useState } from 'react'
import type { ClipboardEvent, KeyboardEvent } from 'react'

type VerificationCodeInputProps = {
  idPrefix: string
  length: 6 | 10
  value: string
  onChange: (value: string) => void
  label: string
  className?: string
}

const VerificationCodeInput = ({ idPrefix, length, value, onChange, label, className = '' }: VerificationCodeInputProps) => {
  const [visible, setVisible] = useState(false)
  const inputs = useRef<Array<HTMLInputElement | null>>([])

  const applyDigits = (rawValue: string, startIndex = 0) => {
    const digits = rawValue.replace(/\D/g, '')
    const next = value.split('')
    if (!digits) {
      if (rawValue.length === 0) onChange(value.slice(0, startIndex))
      return
    }
    digits.split('').forEach((digit, offset) => {
      const targetIndex = startIndex + offset
      if (targetIndex < length) next[targetIndex] = digit
    })
    const updated = next.join('').slice(0, length)
    onChange(updated)
    inputs.current[Math.min(startIndex + digits.length, length - 1)]?.focus()
  }

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, length)
    if (!pasted) return
    event.preventDefault()
    onChange(pasted)
    inputs.current[Math.min(pasted.length, length - 1)]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    if (event.key === 'Backspace' && !value[index] && index > 0) {
      event.preventDefault()
      inputs.current[index - 1]?.focus()
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault()
      inputs.current[index - 1]?.focus()
    } else if (event.key === 'ArrowRight' && index < length - 1) {
      event.preventDefault()
      inputs.current[index + 1]?.focus()
    }
  }

  return (
    <div
      className={`verification-code verification-code--${length} ${className}`}
      role="group"
      aria-label={label}
      onPaste={handlePaste}
    >
      <div className="verification-code__cells">
        {Array.from({ length }, (_, index) => (
          <div className={`verification-code__cell${length === 6 && index === length - 1 ? ' verification-code__cell--final' : ''}${!visible && value[index] ? ' verification-code__cell--masked' : ''}`} key={index}>
            <input
              ref={(element) => { inputs.current[index] = element }}
              id={index === 0 ? idPrefix : undefined}
              type="text"
              inputMode="numeric"
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              pattern="[0-9]"
              maxLength={1}
              value={value[index] ?? ''}
              aria-label={`${label}, digit ${index + 1}`}
              onChange={(event) => applyDigits(event.target.value, index)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              required
            />
            {!visible && value[index] ? <span className="verification-code__mask" aria-hidden="true">•</span> : null}
          </div>
        ))}
      </div>
      <button
        className="verification-code__visibility"
        type="button"
        onClick={() => setVisible((current) => !current)}
        aria-label={visible ? `Hide ${label}` : `Show ${label}`}
        aria-pressed={visible}
        title={visible ? 'Hide code' : 'Show code'}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible ? <path d="M3 3l18 18" /> : null}
        </svg>
      </button>
    </div>
  )
}

export default VerificationCodeInput
