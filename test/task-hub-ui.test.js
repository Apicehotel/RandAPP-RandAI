import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Hub Task (PR #170 e rifinitura): le regole sono solo CSS, quindi si fissano sul sorgente.
// Requisiti: etichette dei contatori mai spezzate a metà parola e centrate nella sede
// da due righe (uniformi in tutte e sei le voci); tasti «+ Nuovo …» su una riga sola.
const base = readFileSync(new URL('../src/ui/base.css', import.meta.url), 'utf8')

function rule(selector) {
  const i = base.indexOf(selector)
  assert.notEqual(i, -1, `regola mancante: ${selector}`)
  const open = base.indexOf('{', i)
  const close = base.indexOf('}', open)
  return base.slice(open + 1, close)
}

test('hub Task: etichette contatori intere e centrate nella sede da due righe', () => {
  const r = rule('.task-hub .stats3.mini small')
  assert.match(r, /overflow-wrap:\s*normal/)
  assert.match(r, /hyphens:\s*none/)
  assert.match(r, /min-height:\s*2\.5em/) // due righe a line-height 1.25: sede identica per tutte
  assert.match(r, /display:\s*flex/)
  assert.match(r, /justify-content:\s*center/) // testo centrato in verticale nella sede
  assert.match(r, /text-align:\s*center/)
})

test('hub Task: tasti «+ Nuovo …» su una riga sola, carattere da scheda stretta', () => {
  const r = rule('.task-hub .hub-choice .btn')
  assert.match(r, /white-space:\s*nowrap/)
  assert.match(r, /font-size:\s*var\(--fs-xs\)/)
  assert.match(r, /padding-inline:\s*var\(--gap-tight\)/)
})

test('hub Task: sotto i 380 px le schede si impilano (regola della #170 invariata)', () => {
  assert.match(base, /@media \(max-width: 380px\) \{ \.task-hub \{ grid-template-columns: minmax\(0, 1fr\); \} \}/)
})
