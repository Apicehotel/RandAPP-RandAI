import { notifSound, readNotifSoundId, writeNotifSoundId } from './notifications.js'
import { playNotes } from './siren.js'

// Riproduzione in app del suono notifica scelto (da HotelGio: lì erano file mp3,
// qui le note sono sintetizzate sul contesto audio condiviso, come la sirena).
// Ad app chiusa la notifica arriva col suono di sistema del telefono: questo suono
// vale solo con l'app aperta, quando il contatore delle non lette cresce.
const storage = () => { try { return window.localStorage } catch { return null } }

export const currentNotifSoundId = () => readNotifSoundId(storage())

// Salva la scelta sul dispositivo e la fa ascoltare subito (anteprima, come in HotelGio).
export function chooseNotifSound(id) {
  const saved = writeNotifSoundId(storage(), id)
  playNotes(notifSound(saved).notes)
  return saved
}

export function playNotifSound() {
  const sound = notifSound(currentNotifSoundId())
  if (!sound.notes.length) return false
  return playNotes(sound.notes)
}
