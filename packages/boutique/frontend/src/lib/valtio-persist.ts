import { proxy, subscribe } from 'valtio'

export function resetStore<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  T extends Record<string, any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  E extends Record<string, any>
>(store: T, defaults: E) {
  for (const key in defaults) {
    // Clone, so that the store never changes the defaults.
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    store[key] = structuredClone(defaults[key])
  }
}

export function valtioPersist<TState extends object>(
  localStorageKey: string,
  initialState?: TState
): TState {
  const data = localStorage.getItem(localStorageKey)
  // `proxy` writes changes through to the object it is given. Clone the initial
  // state, so that it can still be used to reset the store.
  const proxiedData = proxy(
    data !== null ? JSON.parse(data) : structuredClone(initialState)
  )
  subscribe(proxiedData, () =>
    localStorage.setItem(localStorageKey, JSON.stringify(proxiedData))
  )
  return proxiedData
}
