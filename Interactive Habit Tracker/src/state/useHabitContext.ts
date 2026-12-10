import { useContext } from 'react'
import { HabitContext, type HabitContextValue } from './contexts'

export function useHabitContext(): HabitContextValue {
  const ctx = useContext(HabitContext)
  if (!ctx) throw new Error('useHabitContext must be used within <HabitProvider>')
  return ctx
}
