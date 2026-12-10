import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTickerSearch } from '../hooks/useTickerSearch'

interface Props {
  onSelect: (symbol: string) => void
}

export function SearchBar({ onSelect }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const { results, loading, failure } = useTickerSearch(query)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  // A failed search is not an empty one: saying "No matches" would claim the
  // ticker does not exist.
  const failureText =
    failure === 'rate-limited'
      ? 'Search is busy: the data provider allows a few calls a minute. Try again shortly.'
      : "Search isn't available right now."
  const failed = open && query.trim() !== '' && results.length === 0 && !loading && failure !== undefined

  function choose(symbol: string) {
    onSelect(symbol.toUpperCase())
    setQuery('')
    setOpen(false)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && query.trim()) {
      const typed = query.trim().toUpperCase()
      const exact = results.find((r) => r.symbol === typed)
      choose(exact?.symbol ?? results[0]?.symbol ?? typed)
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div className="search" ref={ref}>
      <span className="search__icon" aria-hidden>🔍</span>
      <input
        value={query}
        placeholder="Search symbol or company…"
        // The proxy refuses longer searches (api/_handler.ts); keep the two equal.
        maxLength={64}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        aria-label="Search ticker"
      />
      {/* Always mounted, outside the list that comes and goes, so a failure is
          announced when its text arrives: a live region created already holding
          its text may not be announced at all. */}
      <span className="sr-only" role="status">
        {failed ? failureText : ''}
      </span>
      {open && query.trim() && (
        <ul className="search__results">
          {results.length === 0 &&
            !loading &&
            (failed ? (
              <li className="search__empty">{failureText}</li>
            ) : (
              <li className="search__empty">No matches</li>
            ))}
          {results.map((t) => (
            <li key={t.symbol}>
              <button onClick={() => choose(t.symbol)}>
                <strong>{t.symbol}</strong>
                <span>{t.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
