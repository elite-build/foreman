// Small key-value storage for the app, in the Keychain (iOS) or Keystore (Android). The web build (only for screenshots)
// uses localStorage.
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

export const storage = Platform.OS === 'web'
  ? {
      get: async (key: string) => globalThis.localStorage?.getItem(key) ?? null,
      set: async (key: string, value: string) => { globalThis.localStorage?.setItem(key, value) },
      remove: async (key: string) => { globalThis.localStorage?.removeItem(key) }
    }
  : {
      get: (key: string) => SecureStore.getItemAsync(key),
      set: (key: string, value: string) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }),
      remove: (key: string) => SecureStore.deleteItemAsync(key)
    }
