import { test } from 'node:test'
import assert from 'node:assert/strict'
import { yuanToFen } from '../src/lib/presentation.js'

test('entered yuan amounts become exact integer fen without rounding fractional input', () => {
  for (let fen = 1; fen <= 10000; fen++) {
    const yuan = Math.floor(fen / 100) + '.' + String(fen % 100).padStart(2, '0')
    assert.equal(yuanToFen(yuan), fen)
  }
  assert.equal(yuanToFen(' 1.9 '), 190)
  assert.equal(yuanToFen('001'), 100)
  for (const invalid of ['', '1.005', '-1', '1e2', 'NaN', '1.', '.9', '1000']) {
    assert.equal(yuanToFen(invalid), 0)
  }
})
