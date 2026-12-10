import { useContext } from 'react'
import { BoardContext, type BoardContextValue } from './contexts'

/** Low-level accessor. Most components should use the richer hooks in /hooks. */
export function useBoardContext(): BoardContextValue {
  const ctx = useContext(BoardContext)
  if (!ctx) throw new Error('useBoardContext must be used within <BoardProvider>')
  return ctx
}
