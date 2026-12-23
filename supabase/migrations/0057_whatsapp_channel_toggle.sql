-- 0057 — Interruttore del canale WhatsApp per struttura, in Impostazioni.
-- Ordine di Domenico (2026-12-23): «Metti un tasto di attivazione e disattivazione
-- per ogni struttura nella sezione impostazioni».
-- Il canale è randapp.whatsapp_channels (0040): la tabella resta chiusa al browser
-- (revoke all da anon e authenticated), quindi lettura e cambio passano da queste
-- due funzioni SECURITY DEFINER, sullo stesso modello delle altre admin (0024):
--   · admin_whatsapp_channels(p_hotel): stati di TUTTE le strutture; richiede
--     admin.access sulla struttura aperta in Impostazioni. Ogni riga porta anche
--     can_manage = admin.access su QUELLA struttura: chi non la amministra vede
--     lo stato ma non può toccare il suo interruttore.
--   · admin_whatsapp_channel_set(p_hotel, p_target_hotel, p_enabled): richiede
--     admin.access sia sulla struttura aperta sia su quella da cambiare.
-- Accendere un canale attiva l'ingresso WhatsApp di quella struttura sul progetto
-- nuovo (randapp-whatsapp-inbound crea le segnalazioni dai messaggi in arrivo):
-- per questo in app il cambio chiede conferma (scheda WhatsApp in Settings.jsx).
-- Qui NON si tocca Twilio: il webhook dei numeri si ripunta a parte, per struttura.

create or replace function randapp.admin_whatsapp_channels(p_hotel text)
returns jsonb
language plpgsql stable security definer set search_path = randapp, pg_temp as $$
begin
  if not randapp.has_permission(p_hotel, 'admin.access') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'hotel_id', c.hotel_id,
             'enabled', c.enabled,
             'can_manage', randapp.has_permission(c.hotel_id, 'admin.access')
           ) order by c.hotel_id)
      from randapp.whatsapp_channels c
  ), '[]'::jsonb);
end;
$$;

create or replace function randapp.admin_whatsapp_channel_set(p_hotel text, p_target_hotel text, p_enabled boolean)
returns jsonb
language plpgsql security definer set search_path = randapp, pg_temp as $$
declare v_enabled boolean;
begin
  if not randapp.has_permission(p_hotel, 'admin.access') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  if not randapp.has_permission(p_target_hotel, 'admin.access') then
    raise exception using errcode = '42501', message = 'non autorizzato';
  end if;
  update randapp.whatsapp_channels
     set enabled = p_enabled, updated_at = now()
   where hotel_id = p_target_hotel
   returning enabled into v_enabled;
  if not found then
    raise exception using errcode = 'P0002', message = 'canale non trovato';
  end if;
  return jsonb_build_object('hotel_id', p_target_hotel, 'enabled', v_enabled);
end;
$$;

revoke all on function
  randapp.admin_whatsapp_channels(text), randapp.admin_whatsapp_channel_set(text, text, boolean)
  from public, anon;
grant execute on function
  randapp.admin_whatsapp_channels(text), randapp.admin_whatsapp_channel_set(text, text, boolean)
  to authenticated;
