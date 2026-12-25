# Ricollegamento RandAI e trasferimento funzioni Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Rendere RandAI coerente con i dati e i permessi del Supabase dedicato RandApp, recuperando dalle vecchie app soltanto comportamenti verificati.

**Architecture:** RandAPP-RandAI resta l'unica destinazione applicativa. Conservare la diagnostica HVAC e il contesto operativo già portati da MultiHotel; completare la lettura sensori e correggere la pertinenza delle procedure senza copiare i vecchi client o usare direttamente i database precedenti durante l'uso dell'app.

**Tech Stack:** React, Node test runner, Supabase Edge Functions, Postgres/RLS. Nessuna nuova dipendenza.

**Spec:** richieste dell'utente del 25 dicembre 2026: prendere il meglio funzionante di MultiHotel e HotelGio; RandApp ha Supabase dedicato; sensori già collegati alle API eWeLink; trasferire lo storico solo alla fine con backup/export/import; fonte ufficiale dello storico = HotelGio.

## Global Constraints

- Destinazione: repository `Apicehotel/RandAPP-RandAI`, app https://randapphotel.vercel.app, Supabase `cjnguggeuodxqlqeqczm`, schema `randapp`.
- Sorgente ufficiale dati: HotelGio, Supabase `jmhzmwyolxzacjunfwcq`; Apice MultiHotel è fonte di funzioni, non una seconda copia dello storico.
- Primo blocco: nessun import dello storico, nessuna modifica alle vecchie app, nessuna accensione di invii/notifiche o manovra sugli impianti.
- Ramo `codex/ricollega-randai-multihotel`, PR e test prima dell'integrazione; niente merge automatico.
- Conservare i permessi server e l'isolamento per hotel; nessuna chiave privilegiata al browser.
- Non attivare modelli generativi: il recupero deterministico attuale deve prima rispondere correttamente.
- Rispettare il lavoro UI già assegnato ad altri indicato in `docs/STATO.md`.

## Evidenze verificate

| Area | Risultato osservato il 25/12/2026 | Decisione |
|---|---|---|
| Produzione | Vercel READY sul commit `a2439c23ffeecf042b57a0e242e184580f46897d`; CI verde | Usare questa base, non il vecchio repository |
| Test base | `npm test`: 564 superati, 0 falliti | Mantenere verde l'intera suite |
| Login | Randagio accede e vede le tre strutture | Conservare il flusso attuale |
| eWeLink | 44 dispositivi aggiornati su 66 rilevati, 22 non associati; 45 sensori attivi nel DB, 44 aggiornati da meno di 30 minuti | Conservare OAuth e cron ogni 20 minuti; non assegnare dispositivi senza corrispondenza certa |
| Sensore mancante | `Temp acqua sanitaria jazz` mai aggiornato | Verificare condivisione/identità; non inventare valori o eliminare la riga |
| RandAI | Alla domanda sui sensori della struttura risponde con la numerazione delle camere Jazz/Wine | Correggere recupero e pertinenza |
| Causa sensori | `randai_sensor_context` restituisce 0 righe alla domanda generica sui sensori; cerca parole di clima/temperatura ma non `sensori` | Collegare la domanda alla fonte sensori attuale |
| Causa pertinenza | La categoria `struttura` della procedura camere fa punteggio su `questa struttura` | Non trattare contesto generico come tema tecnico |
| Codice già portato | HVAC e contesto operativo del servizio pubblicato coincidono con MultiHotel | Non ricopiarli o regredire alle vecchie regole |
| Dati operativi nuovi | Nessuna riga nelle tabelle interrogate di segnalazioni, interventi, planning e housekeeping; 3 procedure RandAI HotelGiò | Non presentare gli zeri come perdita dati; import finale separato |

## Review Focus

1. Domande `sensori di questa struttura` o `sensori Hotel Giò`: nessuna procedura sulle camere.
2. Letture mancanti, offline o scadute: nessun valore presentato come attuale; soglia coerente con Sensori (30 minuti).
3. Jazz/Wine e cambio hotel: nessun dispositivo o messaggio della struttura precedente nella risposta.
4. Utente senza `sensors.view`: nessuna esposizione di misure tramite il client privilegiato.
5. Richieste su acqua calda e azioni operative: mantenere i casi di regressione esistenti, nessuna scrittura implicita.

### Task 1: Recupero sensori dal progetto dedicato

**Files:** `supabase/functions/randai-assistant/index.ts`, nuovo helper in `supabase/functions/_shared/`, `test/randai.test.js` o nuovo test mirato.

**Interfaces:** input `{hotel_id, query, context_query?}` invariato; output `sensors` compatibile con `formatAssistantReply`; dati da `randapp.sensors` e `sensor_settings`, con hotel e permessi reali.

- [x] Scrivere test che riproducono la domanda reale, letture assenti/vecchie, soglie stagionali e separazione per hotel.
- [x] Eseguire i test e osservare il fallimento prima della correzione.
- [x] Collegare il recupero alle misure attuali rispettando `sensors.view`, evitando copie di dati e nuove tabelle.
- [x] Eseguire i test mirati, i controlli di sintassi Edge e `npm test`.

### Task 2: Pertinenza delle procedure approvate

**Files:** `supabase/functions/_shared/randai-query-scope.js`, test RandAI.

**Interfaces:** `scoreRandAIProcedure(procedure, query)` mantiene tipo di ritorno e comportamento delle procedure tecniche pertinenti.

- [x] Aggiungere i casi reali con `struttura` e nome hotel, più i casi validi di riconoscimento camere.
- [x] Verificare il fallimento, poi escludere i soli riferimenti generici dal punteggio tecnico.
- [x] Verificare anche Q6 acqua calda, Q7 clima e Q11 azioni già coperti.

### Task 3: Verifica delle funzioni da conservare e dei collegamenti mancanti

**Files:** documento confronto in `docs/`, eventuali adattatori RandAI mirati; `README.md`, `docs/STATO.md`.

**Interfaces:** riusare i servizi già portati (`randai-operational-priority`, `randai-issue-workspace`, gateway con conferma), preservandone i contratti.

- [x] Confrontare servizi pubblicati MultiHotel/HotelGio con quelli RandApp: recupero conoscenza, sensori, WhatsApp, urgenze, planning, offline e housekeeping.
- [x] Per ogni voce registrare: già portata e verificata / collegamento da completare / dipendenza esterna da configurare / esclusa con motivo.
- [x] Implementare solo adattamenti con sorgente e verifica disponibili; registrare separatamente i trasferimenti che richiedono dati ufficiali o prove hardware.
- [x] Aggiornare README e STATO con i risultati effettivi e i limiti.

### Task 4: Collaudo e consegna

- [x] Eseguire `npm run check` con le dipendenze del lockfile, e controllare il risultato CI del ramo.
- [x] Riesaminare il diff e provare dall'app Vercel le domande sensori, camere, clima, dati mancanti e cambio struttura dopo la pubblicazione autorizzata del servizio.
- [x] Consegnare PR e stato di ciò che è pubblicato rispetto a ciò che resta nel ramo.
- [x] Non dichiarare conclusa l'intera migrazione con i soli test del primo blocco.

## Fase finale separata: storico ufficiale HotelGio

Solo dopo il collaudo funzionale: backup origine e destinazione, export coerente da HotelGio, mappatura campi/identità/hotel/foto, import di prova ripetibile, conteggi e controlli anti-duplicato, quindi import definitivo concordato. Nessuno storico operativo da MultiHotel viene sommato automaticamente. Conservare le vecchie app come ritorno finché il confronto è superato.


## Registro esecuzione — 25/12/2026

- Autorizzazione utente a proseguire ed eseguire le correzioni mentre dorme; import storico rinviato alla fine.
- Sicurezza: Vite 8.3.7, audit CI aggiunto, audit locale 0 vulnerabilità.
- Task 1–2: implementati; test mirati e del vero handler superati. Intera suite 579/579, build e budget bundle superati.
- Revisione indipendente: tre rilievi corretti con test osservati prima fallire e poi passare (domanda tecnica con sonda, relay privo di stato, richiesta mista sensori/interruttori).
- Task 3: inventario verificato salvato in `docs/PORTING_2026-12-25.md`; niente trasferimenti impliciti dello storico né sovrascrittura UI degli altri strumenti.
- Task 4: PR #181, prima CI verde; servizio v9 pubblicato e provato dal vivo. Frontend/Vite in PR, nessun merge. Aggiunto test di isolamento HVAC con device_key duplicato: RED→GREEN; versione finale v9 pubblicata e collaudata online.
