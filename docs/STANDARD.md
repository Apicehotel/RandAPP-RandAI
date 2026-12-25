# STANDARD — come lavorare su questo repo (per tutti gli agenti)

File di **standardizzazione** per Claude, Cursor e Codex. Se README e codice divergono, correggi la documentazione; se il database e il codice divergono, **non inventare**: segnala lo scarto in `docs/STATO.md` e aspetta conferma prima di applicare migrazioni.

Regole obbligatorie di collaborazione: [`AGENTS.md`](../AGENTS.md). Come funziona l'app: [`README.md`](../README.md). Stato operativo: [`docs/STATO.md`](./STATO.md).

---

## 1. Fonti di verità (in ordine)

| Cosa | Dove |
|------|------|
| Comportamento utente, stack, comandi | `README.md` |
| Regole di collaborazione AI | `AGENTS.md` |
| Cosa è fatto / in corso / da fare | `docs/STATO.md` |
| **Come standardizzare** (questo file) | `docs/STANDARD.md` |
| Schema e sicurezza reale | `supabase/migrations/*.sql` (RLS e grant) |
| Elenco ruoli UI | `src/lib/admin.js` → `ROLES` + `src/lib/permissions.js` → `ROLE_LABELS` |
| Elenco categorie | `src/lib/queue.js` → `CATEGORIES` |

Non duplicare matrici lunghe nel README: collega qui o al file sorgente.

---

## 2. Branch e consegne

- Prefisso: Claude `claude/…`, Cursor `cursor/…`, Codex `codex/…`. Mai commit diretti su `main`.
- Prima: `git fetch origin && git rebase origin/main` (o parti da `main` aggiornato).
- Controlla `docs/STATO.md` → **In corso**: non toccare il lavoro di un altro strumento.
- Dopo ogni modifica: aggiorna `README.md` se cambia il funzionamento **e** aggiungi una riga in `docs/STATO.md` (Fatto / Da fare / Note).
- Commit: messaggi brevi in italiano all'imperativo (`Aggiungi…`, `Correggi…`).
- Mai PIN, password, token, chiavi API, hash nel README, nei commit, nel codice o nei log. Solo **nomi** di variabili d'ambiente.

---

## 3. Migrazioni e database

### Ordine
1. Nuova migrazione = file successivo in `supabase/migrations/` (`0034_….sql`, …), mai modificare una migrazione già applicata in produzione se si può evitare: meglio una migrazione nuova.
2. Schema **solo** `randapp.*`. **Non creare né modificare oggetti in `public`** (vecchia app) senza ok esplicito dell'utente.
3. Funzioni edge con nomi propri (`randapp-pin-auth`, `randapp-admin`, `randapp-pin-recovery`, `ewelink-sync`, `notify-dispatch`, `legacy-sync`): non sovrascrivere `pin-auth` / `presence-status` della vecchia app.

### Stato applicato (da aggiornare in STATO quando cambia)
Aggiornare sempre questa tabella e la sezione equivalente del README dopo un deploy DB.

| Intervallo | Stato sul progetto condiviso |
|------------|------------------------------|
| `0000`–`0027` | Trattare come **applicate** (aggancio + admin + recovery + AI; vedi Fatto in STATO) |
| `0028` telefoni condivisi | **Applicata** su Apice MultiHotel (cronologia 2026-11-07) |
| `0029` username / profilo | **Applicata** su Apice MultiHotel (cronologia 2026-11-07) |
| `0030` Consumi v2 | **Applicata** su Apice MultiHotel (cronologia 2026-11-07) |
| `0031` ruoli legacy | **Applicata** su Apice MultiHotel (2026-11-08) |
| `0032` categorie edilizio | **Applicata** su Apice MultiHotel (2026-11-08) |
| `0033` harden UPDATE / foto / slot sale | **Applicata** su Apice MultiHotel (2026-11-08) |
| `0034` isolamento foto | **Applicata** su Apice MultiHotel (2026-11-08) |
| `0035` protezione permessi globali | **Applicata** su Apice MultiHotel (2026-11-08): funzione `can_manage_global_roles` verificata, 2 admin globali su 3 hotel attivi. |
| `0036` cestino di 7 giorni | **Applicata** su Apice MultiHotel (2026-11-13): tabella `randapp.cestino`, trigger `cestino_salva` su 10 tabelle operative, job `randapp-cestino-7-giorni` (03:40 UTC). Provata con un test annullato (lavoro + 2 giorni cancellati e ripristinati senza duplicati). |
| `0037` schermata Cestino | **Applicata** su Apice MultiHotel (2026-11-13): funzioni `randapp.cestino_elenco/_ripristina/_elimina/_svuota` (permesso `admin.access`, filtro per struttura), grant solo a `authenticated`. Verificati i grant; prova funzionale con sessione admin reale da fare. |
| `0038` interventi multipiano | **Applicata** su Apice MultiHotel (2026-11-16): `interventions_rooms_check` da 60 a 300 camere. Verificata dal database. |
| `0039` camere fatte dell'intervento | **Applicata** su Apice MultiHotel (2026-11-16): funzione `randapp.set_intervention_rooms` (permesso `interventions.update`, aggiornamento atomico di `rooms_done`). Provata con rollback: segna, toglie, ignora camere non dell'intervento, rifiuta senza utente. |
| `0040` ricezione WhatsApp | **Applicata** su Apice MultiHotel (2026-11-16): tabelle `randapp.whatsapp_channels` (numero→struttura, `enabled` spento di default) e `randapp.whatsapp_inbound` (messaggi ricevuti, anti-doppione), nessun accesso dal browser. Funzione `randapp-whatsapp-inbound` pubblicata, canale spento. |
| `0041` pezzo in attesa | **Applicata** su Apice MultiHotel (2026-11-20): colonna `randapp.issues.part_needed` (max 200 caratteri) + grant update solo su quella colonna. |
| `0042` tecnici | **Applicata** su Apice MultiHotel (2026-11-20): `technician_competencies`, `external_technicians`, `external_technician_competencies` con RLS (lettura `technicians.view`), scrittura solo con `manage_technician` / `set_technician_competencies` (`technicians.manage`), `issues.technician_id` + trigger stessa struttura. Nessun DELETE dal browser. |
| `0043` link tecnico | **Applicata** su Apice MultiHotel (2026-11-20): `technician_links` (solo impronta SHA-256 del codice, scadenza 72 h, revocabile) e `technician_events`, RLS senza accesso diretto; lettura eventi con `issues.view`; `create_technician_link` (`issues.update` + `technicians.view`); `portal_get`/`portal_event` revocate a tutti, usate solo da `randapp-technician-portal`. |
| `0044` appuntamento tecnico | **Applicata** (2026-11-20): `issues.appointment_at` (nessun grant al browser, scritta solo da `portal_event`), `technician_events.arrival_at`, tipo evento `arrival_set`; `portal_event` con data, link esteso a appuntamento + 12 h; funzioni portale sempre revocate a tutti. |
| `0045` durata link tecnico | **Applicata** (2026-11-20): scadenza = appuntamento + 15 gg e inizio intervento + 15 gg; `revoke_technician_links` (`issues.update`). |
| `0058` cestino planning | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-23): funzioni `planning_work_delete` (`planning_work.update`) e `sale_booking_delete` (`planning_sale.update`); le DELETE passano dai trigger del cestino (0036). |
| `0059` modifica lavoro planning | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-23): funzione `planning_work_update` (`planning_work.update`) per descrizione/categoria/assegnatari/giorni; i giorni tolti passano dal cestino (0036). |
| `0060` nota giorno planning | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-23): colonna `planning_work_days.note` (max 500) e funzione `planning_work_day_note` (`planning_work.update`). |
| `0061` applica ai giorni successivi | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-23): funzione `planning_work_day_set_following` (`planning_work.update`): stesso stato (Da finire/Fatto) sui giorni successivi ancora aperti dello stesso lavoro; i «fatto» non si riaprono, gli annullati non si toccano. |
| `0062` planning in tempo reale | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-23): `planning_works`, `planning_work_days`, `sale_bookings` nella pubblicazione `supabase_realtime` con REPLICA IDENTITY FULL; nessuna policy/grant nuovo. Client `src/lib/planning-realtime.js`. |
| `0063` invio WhatsApp automatico urgenze | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-23): funzione `notify_urgent_whatsapp` in `notify_run()`: invoca via pg_net `send-urgenza-whatsapp` una sola volta per avviso aperto (memoria `notification_state`, chiave `urgenza_wa:<id>`), solo con canale notifiche WhatsApp della struttura acceso e almeno un manutentore presente con numero noto; a condizioni assenti l'avviso non si segna. Segreto `x-sync-secret` estratto nel DB dalla command del job `randapp-notify-dispatch`. |
| `0064` chat interna (canale + DM) | **Applicata sul progetto nuovo RandApp** (`cjnguggeuodxqlqeqczm`, 2026-12-24): tabelle `chat_threads`, `chat_participants`, `chat_messages`, `chat_reads` (RLS attiva, lettura solo a chi può vedere la conversazione, scritture solo via RPC SECURITY DEFINER con controllo iscrizione/partecipazione); un canale per struttura (creato al volo) + DM tra colleghi (una per coppia, `dm_key`); notifiche in casella solo per le DM (kind nuovo `chat_dm`, via `randapp.notify`, senza doppioni finché non letta); `chat_messages` in `supabase_realtime` con REPLICA IDENTITY FULL. Client: sezione Chat (elenco, conversazione, nuovo messaggio), badge non-letti nel menu. |
| `0065` chat: gruppi | **Applicata sul progetto nuovo RandApp** (2026-12-24): terzo tipo di conversazione `gruppo` (nome in `chat_threads.title`, membri in `chat_participants`); crea il gruppo qualsiasi membro attivo scegliendo i colleghi della stessa struttura; i membri li gestisce solo il creatore (`chat_create_group`, `chat_group_members`, `chat_group_add`, `chat_group_remove`); `chat_threads_list` v2 con titolo gruppo, creatore, numero membri e nome dell'ultimo mittente. Nessuna notifica in casella per i gruppi: solo badge. |
| `0066` chat: correzione lista | **Applicata sul progetto nuovo RandApp** (2026-12-24): `chat_threads_list` ricreata identica alla 0065 ma con la creazione del canale protetta da eccezione di unicità — il predicato `ON CONFLICT … where kind = …` collideva con la colonna di uscita `kind` (errore 42702, trovato dal collaudo dal vivo). |
| `0067` chat stile WhatsApp | **Applicata sul progetto nuovo RandApp** (2026-12-24): messaggi `text`/`photo`/`voice` (bucket privato `chat-media`, percorso `<thread>/<file>`, policy di lettura/caricamento solo per i membri della conversazione, URL firmati; nessuna cancellazione file dai client), citazioni (`reply_to`), modifica dei propri testi (`edited_at`), eliminazione logica per tutti (`deleted_at`, segnaposto), reazioni a interruttore (tabella `chat_reactions`, set fisso di 6 emoji, realtime), ricevute (DM: `chat_thread_state`; canale/gruppi: `chat_read_by`), ricerca nei messaggi (`chat_search`, ILIKE con jolly neutralizzati); `chat_threads_list` v3 con tipo dell'ultimo messaggio. «Sta scrivendo…» via broadcast Realtime (nessun dato su DB); presenza online non costruita (la presenza esistente è quella di turno). |
| `0068` chat: gruppi tra strutture | **Applicata sul progetto nuovo RandApp** (2026-12-24, allineamento UI MultiHotel proposta v2 n. 4): i gruppi possono includere colleghi di altre strutture — per i `gruppo` basta essere partecipanti (`chat_can_read` e RLS elenco aggiornati; canale e DM invariati, legati alla struttura ospitante); `chat_threads_list` v4 con gruppi esterni in elenco e colonne `host_hotel_id`/`host_hotel_name`; `chat_unread_total` sullo stesso insieme; nuova `chat_group_candidates` (colleghi attivi di tutte le strutture, per il selettore); `chat_create_group`/`chat_group_add` accettano membri con un'iscrizione attiva qualsiasi; `chat_group_members` con ruolo/struttura del membro (struttura ospitante preferita). L'ospite vede SOLO il gruppo: nessun altro dato della struttura ospitante. |
| `0069` feedback + meteo Home | **Applicata sul progetto nuovo RandApp** (2026-12-24, allineamento UI MultiHotel proposte v2 n. 2 e 7): tabella `randapp.feedback` (inserimento solo a proprio nome da iscritti attivi della struttura; lettura: proprie righe, oppure tutte per admin/direzione della struttura — controllo su `hotel_memberships`; nessun update/delete) e RPC `home_weather(p_hotel)` (SECURITY DEFINER, soli iscritti: espone alla Home l'ultima valutazione meteo di `weather-alerts` salvata in `notification_state`, tabella chiusa ai client). |


**Regola:** se il codice assume una migrazione non ancora applicata, **non redeployare** la funzione edge / non far entrare utenti sui nuovi ruoli finché la migrazione non è sul DB — oppure documenta lo scarto in STATO e lascia un fallback.

**Dopo `0033`:** il client che chiude interventi/segnalazioni può scrivere `completed_by_name`; senza `0033` sul DB il grant colonnare manca e l’update potrebbe fallire se è già stato ristretto — applica `0033` prima o insieme al deploy che usa quei campi. I grant colonnari di `0033` **sostituiscono** l’UPDATE tabellare: senza applicare `0033` il comportamento resta quello precedente (UPDATE pieno, rischio `hotel_id`).

### Checklist dopo una migrazione applicata
1. Aggiorna la tabella sopra + README «Stato dell'aggancio».
2. Se cambia RPC/colonne usate dal client: verifica schermate e test.
3. Se cambia elenco ruoli o `legacy_category`: redeploy delle edge coinvolte (`randapp-admin`, `legacy-sync`, `randapp-pin-auth`).
4. Riga in `docs/STATO.md`.

---

## 4. Ruoli — elenco unico da tenere allineato

**12 ruoli** (6 base + 6 dalla vecchia app). Fonte UI: `ROLES` in `src/lib/admin.js`.

```
admin, direzione, responsabile, manutentore, governante, reception,
capo_governante, portiere_notturno, direttore_congressi, tecnico_esterno, supremo, randai
```

### Quando aggiungi o rinomini un ruolo, aggiorna TUTTI questi punti
1. `src/lib/admin.js` — `ROLES`
2. `src/lib/permissions.js` — `ROLE_LABELS`
3. `scripts/create-user.mjs` — array `ROLES`
4. `supabase/functions/randapp-admin/index.ts` — array `ROLES`
5. Nuova migrazione SQL: `CHECK` su `hotel_memberships.role` e su `reminders.target_roles` (+ eventuali allowlist in `admin_user_update` / `admin_role_set`)
6. Seed permessi in migrazione (come `0031`)
7. Se serve in assegnazioni: `ASSIGNABLE_ROLES` in `src/lib/forms.js`
8. Test: `test/roles-legacy.test.js` (deve restare verde)

Senza `0031` sul DB i CHECK ammettono solo i 6 ruoli base: creare i nuovi ruoli fallisce.

---

## 5. Categorie — elenco unico

Fonte: `CATEGORIES` in `src/lib/queue.js` (icone in `src/lib/forms.js`).

```
Idraulica, Elettrico, Climatizzazione, Arredi, Edilizio, Serramenti,
Filtri, Idromassaggio, Extrapiani, Altro
```

### Quando aggiungi una categoria
1. `src/lib/queue.js` — `CATEGORIES`
2. Icona in `src/lib/forms.js` se manca
3. Se arriva dalla vecchia app: aggiorna `randapp.legacy_category` con **nuova** migrazione (non riscrivere `0015` se già applicata) e/o `supabase/functions/legacy-sync` (`ops.ts` / SQL)
4. Test: `test/categories.test.js`

**Scarto noto:** senza `0032`, `legacy_category` mappa ancora `edilizio` → `Altro` (`0015`); gli interventi in `ops.ts` usano già `Edilizio`. Non documentare solo «Altro» nel README.

---

## 6. Sicurezza e multi-hotel (standard codice)

1. **Ogni query client** su tabelle con `hotel_id` deve filtrare `.eq('hotel_id', hotelId)` (anche se c'è RLS). Stesso per update/delete logici.
2. **Nuove policy UPDATE**: preferire grant a **colonne esplicite** che **escludono** `hotel_id`, `created_by` e campi legacy; modello in `0012_planning_ops.sql` e `0033_harden_updates.sql`. Evitare `grant update` sulla tabella intera. Trigger `forbid_hotel_id_change` su tabelle operative.
3. **Niente DELETE** dal browser sulle tabelle operative (annulla / stato, non cancella).
4. Scritture sensibili (PIN, presenza, magazzino, sync, admin) solo via **RPC / Edge Function**, non insert/update diretti dal client.
5. UI (`can(...)`, rotte): solo UX. La sicurezza vera è RLS + funzioni server.
6. Segreti solo in Supabase Secrets / `public.edge_function_secrets` (vecchia app) / `.env` locale (gitignore). `netlify.toml` può contenere solo variabili `VITE_*` pubbliche (anon key). Preferire `NOTIFY_SYNC_SECRET` dedicato (non riusare il segreto sensori).
7. Foto / `issue_photos`: `WITH CHECK` deve verificare che `issue_id` appartenga allo stesso `hotel_id` (`0033` e `0034`).
8. `admin_role_set` modifica la matrice **globale**: dalla migrazione `0035` solo gli utenti con ruolo `admin` attivo in **tutte le strutture attive** e `admin.access` nella struttura richiesta possono modificarla. Gli admin di singola struttura hanno sola lettura; non attribuire `admin.access` a ruoli operativi senza approvazione.
9. Hook dati: `useAsync` / `useUnread` devono invalidare risposte vecchie (contatore di generazione) al cambio hotel.

---

## 7. Valori fissi da non contraddire

| Tema | Valore corretto | Note |
|------|-----------------|------|
| Scadenza presenza | **7 h 20** (`PRESENCE_MAX_MINUTES = 440` in `src/lib/home.js`; server `expire_presence`) | Non scrivere «16 ore» |
| Login | Una schermata: utente (nome **o** username) + PIN 4 cifre; struttura **dopo** il PIN se multi-hotel | Funzione: `randapp-pin-auth` (non `pin-auth`) |
| Hosting produzione | **Vercel** — https://randapphotel.vercel.app | Netlify = solo prova; default `APP_URL` in recovery va allineato a Vercel |
| Email profilo | **Non unica** (dopo `0029`); stesso numero WhatsApp su più utenti (dopo `0028`) | |
| Schema DB | `randapp` | Client: `db: { schema: 'randapp' }` |

---

## 8. Layout mobile (standard UI)

- Telefono prima: reggere **360 px** e densità Piccolo / Normale / Grande **senza scroll orizzontale**.
- Griglie: `minmax(0, 1fr)` e colonne da variabili (`--hub-cols`, `--tile-cols`, `--sgrid-cols`). Non hardcodare colonne a breakpoint che annullano Grande.
- Token in `src/ui/tokens.css`; `base.css` usa i token (se aggiungi una variabile di layout, mettila nei token o documenta l'eccezione).
- Intestazione fissa: primo blocco `.page` con `h1` (regola in `base.css`).
- Scelte nei moduli: sempre visibili e togliibili (`RoomsPicker` / pattern «scelte visibili»).
- Classi generiche (es. `.center`) non per la barra: usare `nav-*`.

---

## 9. Edge functions — elenco e deploy

| Cartella | Ruolo |
|----------|--------|
| `randapp-pin-auth` | Login PIN, directory nomi/username, admin gate |
| `randapp-admin` | Crea utente / reset PIN (admin) |
| `randapp-pin-recovery` | Recupero PIN email (`APP_URL` = URL app reale) |
| `ewelink-sync` | Sensori (sola lettura) |
| `ewelink-sync-manual` | Lancio manuale sync sensori (solo admin/direzione, JWT) |
| `notify-dispatch` | Invio notifiche |
| `legacy-sync` | Copia notturna dalla vecchia app |

Dopo cambio sorgente: **pubblicare di nuovo** la funzione sul progetto Supabase. Documentare in STATO se manca il redeploy.

---

## 10. Checklist prima di dire «fatto»

1. `npm test` (o almeno i test della zona toccata) e, se tocchi UI/bundle, `npm run check`.
2. Nessun segreto nei diff.
3. README aggiornato se cambia il funzionamento; riga in STATO.
4. Se hai aggiunto ruolo/categoria/migrazione: checklist sezioni 3–5 di questo file.
5. Non dichiarare migrazioni «applicate» se non lo sono sul DB reale.
6. Se tocchi `public/sw.js` o `vite.config.js` (plugin `swPrecache`): tieni i segnaposto `__BUILD__` / `__PRECACHE__` e, se cambia la strategia di cache, incrementa `VERSION`. Una nuova scrittura che deve funzionare offline passa da `src/lib/outbox.js` (vedi README «Modifiche senza rete»): mai accodare un rifiuto del server, solo «server non raggiunto».
