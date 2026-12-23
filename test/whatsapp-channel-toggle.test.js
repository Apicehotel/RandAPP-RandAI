import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/0057_whatsapp_channel_toggle.sql', import.meta.url), 'utf8')
const settings = readFileSync(new URL('../src/screens/Settings.jsx', import.meta.url), 'utf8')
const data = readFileSync(new URL('../src/data/admin.js', import.meta.url), 'utf8')

test('0057: lettura e cambio del canale WhatsApp passano da has_permission admin.access, schema randapp', () => {
  assert.match(sql, /create or replace function randapp\.admin_whatsapp_channels\(p_hotel text\)/)
  assert.match(sql, /create or replace function randapp\.admin_whatsapp_channel_set\(p_hotel text, p_target_hotel text, p_enabled boolean\)/)
  assert.ok(sql.includes("has_permission(p_hotel, 'admin.access')"))
  assert.ok(sql.includes("has_permission(p_target_hotel, 'admin.access')"))
  assert.ok(sql.includes("has_permission(c.hotel_id, 'admin.access')"), 'la lettura deve dire per ogni struttura se chi guarda può cambiarla (can_manage)')
  assert.match(sql, /update randapp\.whatsapp_channels\s+set enabled = p_enabled/)
  assert.match(sql, /revoke all on function[\s\S]*?from public, anon/)
  assert.match(sql, /grant execute on function[\s\S]*?to authenticated/)
  assert.ok(!/\bpublic\./.test(sql.replace(/from public, anon/g, '')), 'non deve toccare lo schema public')
})

test('0057: la tabella whatsapp_channels resta chiusa al browser (niente grant diretti)', () => {
  assert.ok(!/grant\s+(select|update|insert|delete)[^;]*on randapp\.whatsapp_channels/i.test(sql))
  assert.ok(!/create policy[^;]*on randapp\.whatsapp_channels/i.test(sql))
})

test('app: Impostazioni ha la scheda WhatsApp con interruttore per struttura, conferma e stato dal server', () => {
  assert.ok(settings.includes("{ id: 'whatsapp', label: 'WhatsApp' }"))
  assert.ok(settings.includes('Canale WhatsApp'))
  assert.ok(settings.includes('Conferma: accendi'))
  assert.ok(settings.includes('Conferma: spegni'))
  assert.ok(settings.includes('api.whatsappChannels(ctx.hotelId)'), 'lo stato si legge dal server')
  assert.ok(settings.includes('api.setWhatsappChannelEnabled(ctx.hotelId, ask.hotelId, ask.enabled)'))
  assert.ok(settings.includes('can_manage'), 'chi non amministra una struttura non può toccare il suo interruttore')
  assert.ok(data.includes("rpc('admin_whatsapp_channels'"))
  assert.ok(data.includes("rpc('admin_whatsapp_channel_set'"))
})
