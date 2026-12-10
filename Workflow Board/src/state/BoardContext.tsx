import { useEffect, useReducer, type ReactNode } from 'react'
import type { BoardState } from '../types'
import { BoardContext } from './contexts'
import { boardReducer } from './boardReducer'
import { createInitialState } from '../data/seed'
import { STORAGE_KEY } from '../constants'

/** Lazy initialiser: rehydrate from localStorage, or fall back to seed data. */
function init(): BoardState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as BoardState
      if (parsed?.columns && Array.isArray(parsed.columnOrder)) return parsed
    }
  } catch {
    // Corrupt or unavailable storage — fall through to seed data.
  }
  return createInitialState()
}

export function BoardProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(boardReducer, undefined, init)

  // Persist on every change.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      // Ignore quota / availability errors for this mock.
    }
  }, [state])

  // Cross-tab "multiplayer": when another tab saves, hydrate this one. Open the
  // app in two tabs, act as different people, and watch changes sync live.
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== STORAGE_KEY || !event.newValue) return
      try {
        dispatch({ type: 'HYDRATE', state: JSON.parse(event.newValue) as BoardState })
      } catch {
        // Ignore malformed payloads.
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  return <BoardContext.Provider value={{ state, dispatch }}>{children}</BoardContext.Provider>
}
