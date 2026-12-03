# Aggiornamento automatico di NotchUI (Windows)

Installa sul PC l'ultima compilazione riuscita del workflow **Windows release**
per il branch indicato in `%LOCALAPPDATA%\NotchUI-updater\config.json`
(di default `feature/temi-mensola-appunti-timer`).

- **Attivare:** doppio clic su `attiva-aggiornamento-automatico.cmd`. Registra
  un'attivita' pianificata (ogni 10 minuti e all'accesso) e installa subito
  l'ultima versione.
- **Disattivare:** doppio clic su `disattiva-aggiornamento-automatico.cmd`.
- **Registro:** `%LOCALAPPDATA%\NotchUI-updater\updater.log`.

Flusso: fai push sul branch, GitHub compila l'installer (circa 12 minuti),
entro 10 minuti lo script lo installa e riapre NotchUI.

Per scaricare l'installer da una repo privata serve un accesso a GitHub: lo
script usa `NOTCHUI_GITHUB_TOKEN`, oppure `gh auth token`, oppure l'accesso gia'
salvato da Git (Git Credential Manager). Il token non viene salvato dallo script.
