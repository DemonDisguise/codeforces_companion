import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type OverlayApi, type OverlayTimerPayload } from '../shared/ipc'

const overlayApi: OverlayApi = {
  onState: (listener: (state: OverlayTimerPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: OverlayTimerPayload): void => {
      listener(state)
    }
    ipcRenderer.on(IPC_CHANNELS.OVERLAY_STATE, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.OVERLAY_STATE, handler)
    }
  },
  openMain: () => ipcRenderer.invoke(IPC_CHANNELS.OVERLAY_OPEN_MAIN),
  togglePause: () => ipcRenderer.invoke(IPC_CHANNELS.OVERLAY_TOGGLE_PAUSE)
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('overlay', overlayApi)
}
