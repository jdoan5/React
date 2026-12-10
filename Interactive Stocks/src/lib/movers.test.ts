import { describe, expect, it } from 'vitest'
import { makeMove, type DayMove } from './market'
import { isCommonListing, isMoverCandidate, MOVER_FILTER, MOVERS_SHOWN, rankMovers } from './movers'

/** A move from its previous close and close, trading `traded` dollars on the day. */
function move(symbol: string, prevClose: number | null, close: number, traded = 50_000_000): DayMove {
  return makeMove(symbol, close, traded / close, prevClose)
}

const symbols = (moves: readonly DayMove[]) => moves.map((m) => m.symbol)

describe('constants', () => {
  it('filters on a $5 previous close and $10M traded, and shows 10', () => {
    expect(MOVER_FILTER).toEqual({ minPrevClose: 5, minTraded: 10_000_000 })
    expect(MOVERS_SHOWN).toBe(10)
  })
})

describe('isCommonListing', () => {
  it.each([
    ['AAPL', true],
    ['GOOGL', true],
    ['BRK.B', true],
    ['SNOW', true],
    ['F', true],
    ['KIMpL', false],
    ['ABCDW', false],
    ['ABCDU', false],
    ['ABCDR', false],
    ['XYZ.WS', false],
    ['ABC.U', false],
    ['ABC.W', false],
    ['ABCDEF', false],
    ['', false],
  ])('%s -> %s', (symbol, expected) => {
    expect(isCommonListing(symbol)).toBe(expected)
  })
})

describe('isMoverCandidate', () => {
  it('needs a previous close of at least $5', () => {
    expect(isMoverCandidate(move('LOW', 4.99, 6))).toBe(false)
    expect(isMoverCandidate(move('EDGE', 5, 6))).toBe(true)
  })

  it('needs at least $10M traded', () => {
    expect(isMoverCandidate(makeMove('THIN', 1, 9_999_999, 5))).toBe(false)
    expect(isMoverCandidate(makeMove('DEEP', 1, 10_000_000, 5))).toBe(true)
  })

  it('needs a previous close at all', () => {
    expect(isMoverCandidate(move('NEWCO', null, 20))).toBe(false)
  })

  it('needs a common listing', () => {
    expect(isMoverCandidate(move('ABCDW', 10, 20))).toBe(false)
  })

  it('takes another filter', () => {
    expect(isMoverCandidate(move('LOW', 4.99, 6), { minPrevClose: 1, minTraded: 0 })).toBe(true)
  })
})

describe('rankMovers', () => {
  it('keeps a real crash from $10 to $4 but not a $1 to $6 penny spike', () => {
    const lists = rankMovers([move('CRASH', 10, 4), move('PENY', 1, 6)])
    expect(symbols(lists.losers)).toEqual(['CRASH'])
    expect(lists.gainers).toEqual([])
    expect(lists.ranked).toBe(1)
  })

  it('puts gainers highest first and losers lowest first', () => {
    const lists = rankMovers([
      move('TWO', 100, 102),
      move('MFIVE', 100, 95),
      move('NINE', 100, 109),
      move('MONE', 100, 99),
      move('FIVE', 100, 105),
    ])
    expect(symbols(lists.gainers)).toEqual(['NINE', 'FIVE', 'TWO'])
    expect(symbols(lists.losers)).toEqual(['MFIVE', 'MONE'])
  })

  it('a flat day is neither a gainer nor a loser, but can be among the most active', () => {
    const lists = rankMovers([move('FLAT', 50, 50, 900_000_000), move('UP', 50, 51)])
    expect(symbols(lists.gainers)).toEqual(['UP'])
    expect(lists.losers).toEqual([])
    expect(symbols(lists.active)).toEqual(['FLAT', 'UP'])
  })

  it('ranks most active by dollars traded, not shares', () => {
    const lists = rankMovers([
      makeMove('CHEAP', 6, 5_000_000, 6), // $30M on many cheap shares
      makeMove('DEAR', 500, 200_000, 500), // $100M on few dear ones
    ])
    expect(symbols(lists.active)).toEqual(['DEAR', 'CHEAP'])
  })

  it('breaks ties on dollars traded, then on symbol', () => {
    const lists = rankMovers([
      move('BBB', 100, 110, 20_000_000),
      move('AAA', 100, 110, 20_000_000),
      move('CCC', 100, 110, 90_000_000),
      move('ZZZ', 100, 90, 20_000_000),
      move('YYY', 100, 90, 20_000_000),
      move('XXX', 100, 90, 90_000_000),
    ])
    expect(symbols(lists.gainers)).toEqual(['CCC', 'AAA', 'BBB'])
    expect(symbols(lists.losers)).toEqual(['XXX', 'YYY', 'ZZZ'])
    expect(symbols(lists.active)).toEqual(['CCC', 'XXX', 'AAA', 'BBB', 'YYY', 'ZZZ'])
  })

  it('ties equal moves that differ only in the last bits of a double', () => {
    // All exactly +10% or -10%, all shown as such, yet as doubles 6 -> 6.6 is
    // 9.999999999999993 and 8 -> 8.8 is 10.000000000000009.
    const moves = [
      move('SIXUP', 6, 6.6, 500_000_000),
      move('TENUP', 10, 11, 20_000_000),
      move('EGTUP', 8, 8.8, 100_000_000),
      move('SIXDN', 6, 5.4, 500_000_000),
      move('NINDN', 9, 8.1, 20_000_000),
      move('TENDN', 10, 9, 100_000_000),
    ]
    for (const input of [moves, [...moves].reverse()]) {
      const lists = rankMovers(input)
      expect(symbols(lists.gainers)).toEqual(['SIXUP', 'EGTUP', 'TENUP'])
      expect(symbols(lists.losers)).toEqual(['SIXDN', 'TENDN', 'NINDN'])
      // Most active and the filter never looked at the percentage.
      expect(symbols(lists.active)).toEqual(['SIXDN', 'SIXUP', 'EGTUP', 'TENDN', 'NINDN', 'TENUP'])
      expect(lists.ranked).toBe(6)
    }
  })

  it('ties equal moves whose exact percentage ends in half a millionth of a point', () => {
    // All four are exactly 9.9609375% (102/1024 = 153/1536 = 255/2560), and all
    // show as such. As doubles the gainers come out as 9.960937499999996 and
    // 9.960937500000009, and the losers as -9.960937499999996 and
    // -9.960937500000004: either side of the half that a rounded key splits on.
    const moves = [
      move('BIGUP', 10.24, 11.26, 500_000_000),
      move('SMLUP', 15.36, 16.89, 20_000_000),
      move('BIGDN', 10.24, 9.22, 500_000_000),
      move('SMLDN', 25.6, 23.05, 20_000_000),
    ]
    for (const input of [moves, [...moves].reverse()]) {
      const lists = rankMovers(input)
      expect(symbols(lists.gainers)).toEqual(['BIGUP', 'SMLUP'])
      expect(symbols(lists.losers)).toEqual(['BIGDN', 'SMLDN'])
    }
  })

  it('ties equal dollars traded that differ only in the last bits of a double', () => {
    // Both +7% on exactly $32.1M traded, so the symbol decides. As doubles,
    // 10.7 × 3,000,000 is 32099999.999999996 and 32.1 × 1,000,000 is 32100000.
    const moves = [makeMove('AAA', 10.7, 3_000_000, 10), makeMove('BBB', 32.1, 1_000_000, 30)]
    for (const input of [moves, [...moves].reverse()]) {
      const lists = rankMovers(input)
      expect(symbols(lists.gainers)).toEqual(['AAA', 'BBB'])
      expect(symbols(lists.active)).toEqual(['AAA', 'BBB'])
    }
  })

  it('never ranks a previous close that rounds to nothing at four decimals, whatever the filter', () => {
    // A percentage against it would divide by zero, and a NaN would break the sort.
    const loose = { minPrevClose: 0, minTraded: 0 }
    expect(isMoverCandidate(move('DUST', 0.00004, 1), loose)).toBe(false)
    expect(isMoverCandidate(move('TICK', 0.0001, 1), loose)).toBe(true)
  })

  it('still ranks a move a cent bigger above one with more traded', () => {
    const lists = rankMovers([move('TIE', 100, 110, 90_000_000), move('MORE', 100, 110.01, 15_000_000)])
    expect(symbols(lists.gainers)).toEqual(['MORE', 'TIE'])
  })

  it('does not depend on the order of its input', () => {
    const moves = [move('AAA', 100, 103), move('BBB', 100, 97), move('CCC', 100, 103), move('DDD', 100, 100)]
    expect(rankMovers([...moves].reverse())).toEqual(rankMovers(moves))
  })

  it('shows at most `limit` of each, and counts everything ranked', () => {
    const many = Array.from({ length: 15 }, (_, i) => [
      move(`UP${String.fromCharCode(65 + i)}`, 100, 101 + i),
      move(`DN${String.fromCharCode(65 + i)}`, 100, 99 - i),
    ]).flat()
    const shown = rankMovers(many)
    expect(shown.gainers).toHaveLength(MOVERS_SHOWN)
    expect(shown.losers).toHaveLength(MOVERS_SHOWN)
    expect(shown.active).toHaveLength(MOVERS_SHOWN)
    expect(shown.ranked).toBe(30)
    expect(symbols(shown.gainers)[0]).toBe('UPO')
    const three = rankMovers(many, 3)
    expect(three.gainers).toHaveLength(3)
    expect(three.losers).toHaveLength(3)
    expect(three.active).toHaveLength(3)
  })

  it('returns empty lists for no input', () => {
    expect(rankMovers([])).toEqual({ gainers: [], losers: [], active: [], ranked: 0 })
  })

  it('leaves out every symbol the filter drops', () => {
    const lists = rankMovers([
      move('KIMpL', 20, 30),
      move('NEWCO', null, 30),
      move('PENY', 4, 8),
      move('THIN', 20, 30, 1_000_000),
    ])
    expect(lists).toEqual({ gainers: [], losers: [], active: [], ranked: 0 })
  })
})
