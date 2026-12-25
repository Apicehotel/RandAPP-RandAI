import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Solo il livello SQL della 0069: le prove sui moduli client del feedback e
// del manuale (src/lib/feedback.js, src/lib/guide.js) stanno nel ramo UI
// `claude/ui-allineamento-multihotel`, fuori da questa PR (solo backend).
test('0069: tabella feedback con RLS (proprio nome; lettura admin/direzione) e meteo Home', () => {
  const sql69 = readFileSync(new URL('../supabase/migrations/0069_feedback_meteo_home.sql', import.meta.url), 'utf8')
  assert.ok(sql69.includes('create table randapp.feedback'))
  assert.ok(sql69.includes('char_length(body) between 1 and 2000'))
  assert.ok(sql69.includes('user_id = auth.uid() and randapp.is_hotel_member(hotel_id)'), 'inserimento solo a proprio nome da iscritti')
  assert.ok(sql69.includes("m.role in ('admin','direzione')"), 'lettura completa solo admin/direzione della struttura')
  assert.ok(!/grant[^;]*\bdelete\b[^;]*on randapp\.feedback/i.test(sql69), 'nessuna cancellazione dei feedback')
  assert.ok(!/grant[^;]*\bupdate\b[^;]*on randapp\.feedback/i.test(sql69), 'nessuna modifica dei feedback')
  assert.ok(sql69.includes('create or replace function randapp.home_weather(p_hotel text)'), 'RPC meteo per la Home')
  assert.ok(sql69.includes("where key = 'weather:' || p_hotel"), 'legge la valutazione già salvata da weather-alerts')
  assert.ok(sql69.includes('grant execute on function randapp.home_weather(text) to authenticated'))
})
