import { createContext, type Dispatch } from 'react'
import type { BoardState } from '../types'
import type { Action } from './actions'

export interface BoardContextValue {
  state: BoardState
  dispatch: Dispatch<Action>
}

// Lives outside BoardContext.tsx (as does useBoardContext) so that file exports only a component,
// which React Fast Refresh needs in order to update it in place.
export const BoardContext = createContext<BoardContextValue | null>(null)
