import type { ReactNode } from 'react'
import { useDialogA11y } from '../hooks/useDialogA11y'

export interface FocusTrapDialogProps {
  className?: string
  style?: React.CSSProperties
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaModal?: boolean
  onClose?: () => void
  disableEscape?: boolean
  children: ReactNode
}

export function FocusTrapDialog({
  className,
  style,
  ariaLabel,
  ariaLabelledBy,
  ariaModal = true,
  onClose,
  disableEscape = false,
  children
}: FocusTrapDialogProps): React.JSX.Element {
  const ref = useDialogA11y<HTMLDivElement>({
    active: true,
    onClose,
    disableEscape
  })

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={className}
      style={style}
      role="dialog"
      aria-modal={ariaModal ? 'true' : undefined}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      {children}
    </div>
  )
}
