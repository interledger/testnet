import '@testing-library/jest-dom'
import {
  readRuntimeConfigFromEnv,
  RUNTIME_CONFIG_WINDOW_KEY
} from '@/lib/runtimeConfig'

// In the app, `_document.tsx` injects this into every server-rendered page.
Object.assign(window, {
  [RUNTIME_CONFIG_WINDOW_KEY]: readRuntimeConfigFromEnv()
})
