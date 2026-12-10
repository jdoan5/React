import { createContext, type Dispatch } from 'react'
import type { HabitState } from '../types'
import type { Action } from './actions'

export interface HabitContextValue {
  state: HabitState
  dispatch: Dispatch<Action>
}

// Lives outside HabitContext.tsx (as does useHabitContext) so that file exports only a component,
// which React Fast Refresh needs in order to update it in place.
export const HabitContext = createContext<HabitContextValue | null>(null)
