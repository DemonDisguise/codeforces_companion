import { useEffect, useRef, type RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement
  )
}

export interface UseDialogA11yOptions {
  active?: boolean
  onClose?: () => void
  disableEscape?: boolean
}

/**
 * Traps keyboard focus inside a modal dialog, closes on Escape,
 * and restores focus to the element that opened the dialog on close.
 */
export function useDialogA11y<T extends HTMLElement = HTMLDivElement>({
  active = true,
  onClose,
  disableEscape = false
}: UseDialogA11yOptions = {}): RefObject<T | null> {
  const containerRef = useRef<T | null>(null)
  const onCloseRef = useRef(onClose)
  const disableEscapeRef = useRef(disableEscape)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    disableEscapeRef.current = disableEscape
  }, [disableEscape])

  useEffect(() => {
    if (!active) return

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const container = containerRef.current

    if (container && !container.contains(document.activeElement)) {
      const focusables = getFocusableElements(container)
      if (focusables.length > 0) {
        focusables[0].focus()
      } else {
        container.focus()
      }
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      const current = containerRef.current
      if (!current) return

      if (event.key === 'Escape') {
        if (!disableEscapeRef.current && onCloseRef.current) {
          event.preventDefault()
          event.stopPropagation()
          onCloseRef.current()
        }
        return
      }

      if (event.key !== 'Tab') return

      const focusables = getFocusableElements(current)
      if (focusables.length === 0) {
        event.preventDefault()
        current.focus()
        return
      }

      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const activeEl = document.activeElement

      if (event.shiftKey) {
        if (activeEl === first || !current.contains(activeEl)) {
          event.preventDefault()
          last.focus()
        }
      } else if (activeEl === last || !current.contains(activeEl)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (opener && opener.isConnected) {
        opener.focus()
      }
    }
  }, [active])

  return containerRef
}
