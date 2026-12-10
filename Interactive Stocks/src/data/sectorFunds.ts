/** One SPDR sector fund and the sector it tracks. */
export interface SectorFund {
  readonly symbol: string
  readonly sector: string
}

/**
 * The 11 Select Sector SPDR funds, in a fixed order. Which fund tracks which
 * sector is a static fact about the funds, so it lives here; their prices are
 * not: those come from the same market-wide close as everything else. The data
 * has no sectors of its own, so each tile is the fund's own move, never a
 * claim about every stock in the sector.
 */
export const SECTOR_FUNDS: readonly SectorFund[] = Object.freeze([
  { symbol: 'XLK', sector: 'Technology' },
  { symbol: 'XLF', sector: 'Financials' },
  { symbol: 'XLV', sector: 'Health care' },
  { symbol: 'XLY', sector: 'Consumer discretionary' },
  { symbol: 'XLP', sector: 'Consumer staples' },
  { symbol: 'XLE', sector: 'Energy' },
  { symbol: 'XLI', sector: 'Industrials' },
  { symbol: 'XLB', sector: 'Materials' },
  { symbol: 'XLU', sector: 'Utilities' },
  { symbol: 'XLRE', sector: 'Real estate' },
  { symbol: 'XLC', sector: 'Communication services' },
])
