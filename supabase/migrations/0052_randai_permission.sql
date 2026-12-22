-- RandAI (Passo 6.3): permesso dedicato per la console RandAI.
-- La rotta /randai non aveva nessun controllo: con il flag acceso qualunque utente
-- loggato avrebbe aperto la chat. Il permesso `randai.use` segue il modello esistente
-- (stringhe puntate in role_permissions, riga presente = concesso) e nasce concesso
-- solo ad admin e direzione: per tutti gli altri ruoli è fail-closed, come il resto.
-- Le azioni del gateway restano comunque protette lato server (issues.update +
-- interruttore per hotel), questo permesso governa solo l'accesso alla console.

insert into randapp.role_permissions (role, permission) values
  ('admin', 'randai.use'),
  ('direzione', 'randai.use')
on conflict do nothing;
