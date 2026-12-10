import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SearchBar } from './SearchBar'

describe('SearchBar', () => {
  it('mounts its status region empty, before any failure, so the failure is announced when it arrives', () => {
    const out = renderToStaticMarkup(<SearchBar onSelect={() => {}} />)
    const regions = [...out.matchAll(/<[^>]*role="status"[^>]*>([^<]*)</g)]
    expect(regions).toHaveLength(1)
    expect(regions[0][1]).toBe('')
    // Outside the results list, which comes and goes.
    expect(out).not.toContain('<ul')
  })
})
