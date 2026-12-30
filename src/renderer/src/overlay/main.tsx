import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './overlay.css'
import { OverlayApp } from './OverlayApp'

const rootEl = document.getElementById('overlay-root')
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <OverlayApp />
    </StrictMode>
  )
}
