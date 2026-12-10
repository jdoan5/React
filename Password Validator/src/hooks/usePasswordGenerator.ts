import { useCallback, useState } from 'react'
import type { GeneratorOptions } from '../types'
import { DEFAULT_GENERATOR } from '../constants'
import { generatePassword, rerollWithOption } from '../utils/generator'

/** Generator options + the current generated password, regenerated as options change. */
export function usePasswordGenerator(initial: GeneratorOptions = DEFAULT_GENERATOR) {
  const [options, setOptions] = useState<GeneratorOptions>(initial)
  const [password, setPassword] = useState(() => generatePassword(initial))

  const regenerate = useCallback(() => setPassword(generatePassword(options)), [options])

  // Re-roll here, in the event that changes an option, rather than in an effect after the
  // change renders: the new options and their password then arrive in one render.
  // `options` is this render's value, which is current because Generator calls this once
  // per change event and React renders each event's update before the next event.
  const updateOption = useCallback(
    <K extends keyof GeneratorOptions>(key: K, value: GeneratorOptions[K]) => {
      const next = rerollWithOption(options, key, value)
      setOptions(next.options)
      setPassword(next.password)
    },
    [options],
  )

  return { options, password, regenerate, updateOption }
}
