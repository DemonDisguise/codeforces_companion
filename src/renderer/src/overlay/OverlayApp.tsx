import { useEffect, useState, type ReactElement } from 'react'
import type { OverlayTimerPayload } from '../../../shared/browserSafe'

function formatTimerMs(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms))
  const totalSeconds = Math.floor(safeMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  }
  return `${pad(minutes)}:${pad(seconds)}`
}

function computeDisplayMs(state: OverlayTimerPayload | null, nowMs: number): number {
  if (!state || !state.hasSession) {
    return 0
  }
  let total = state.baseActiveTimeMs
  if (state.status === 'active' && state.openSegmentLastSeenAt !== null) {
    const lastSeenMs = Date.parse(state.openSegmentLastSeenAt)
    if (Number.isFinite(lastSeenMs) && nowMs > lastSeenMs) {
      total += nowMs - lastSeenMs
    }
  }
  return Math.max(0, total)
}

export function OverlayApp(): ReactElement {
  const [state, setState] = useState<OverlayTimerPayload | null>(null)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  useEffect(() => {
    const unsubscribe = window.overlay.onState((next) => {
      setState(next)
      setNowMs(Date.now())
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    if (!state || state.status !== 'active') {
      return
    }
    const id = window.setInterval(() => {
      setNowMs(Date.now())
    }, 250)
    return () => {
      window.clearInterval(id)
    }
  }, [state])

  const isPaused = state?.status === 'paused'
  const hasSession = Boolean(state?.hasSession)
  const displayText = hasSession ? formatTimerMs(computeDisplayMs(state, nowMs)) : '--:--'

  return (
    <div
      className={`overlay-pill${isPaused ? ' overlay-pill--paused' : ''}`}
      onDoubleClick={() => {
        void window.overlay.openMain()
      }}
      title={isPaused ? 'Paused — double-click to open app' : 'Double-click to open app'}
    >
      {isPaused ? (
        <span className="overlay-paused-indicator" aria-label="Paused">
          ||
        </span>
      ) : null}
      <span className="overlay-time">{displayText}</span>
    </div>
  )
}
