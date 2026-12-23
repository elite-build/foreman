import { contextBridge, ipcRenderer } from 'electron'
import type { AppInfo } from '../main/appInfo'

const api = {
  info: (): Promise<AppInfo> => ipcRenderer.invoke('app:info')
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
