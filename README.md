# NotchUI

Overlay desktop personale per Windows, realizzato con Tauri v2, Rust e Angular.
L'app resta locale: non richiede account, cloud o servizi remoti.

## Avvio in sviluppo

Prerequisiti: Node.js, npm, Python 3.12, Rust con target MSVC e Microsoft C++ Build Tools.

```powershell
npm install
py -3.12 -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm run tauri:dev
```

La build di produzione si avvia con `npm run tauri:build`.
Per avviare soltanto il frontend e il backend locale, usa `npm run dev`.
Il server FastAPI ascolta esclusivamente su `127.0.0.1:8765`; lo stato
multimediale viene inviato su `/ws` quando cambia.

## Struttura

- `src/`: interfaccia Angular standalone e stili.
- `src-tauri/`: finestra overlay, posizionamento e rilevamento del puntatore Windows.
- `backend/`: API FastAPI locale, WebSocket e integrazione Windows SMTC.

La finestra nativa resta fissa a 600 × 320 punti logici; il rilevamento del puntatore
usa coordinate fisiche del monitor per gestire correttamente il ridimensionamento DPI.
La **Mensola** raccoglie file e cartelle trascinati sull'isola (fino a 24, salvati
come percorsi in locale): clic per aprirli con l'app predefinita, lente per
mostrarli in Esplora file. Gli **Appunti** sono note veloci salvate in locale,
con link apribili nel browser, copia negli appunti e note fissate in alto.
Il **Timer** è un conto alla rovescia con durate rapide; mentre è attivo il tempo
residuo compare anche nell'isola compatta e alla fine suona un breve avviso.
Nelle Impostazioni sono disponibili i temi Liquid Glass, Vetro Scuro, Opaco,
Ghiaccio, Aurora, Tramonto, Neon e Sakura, più un colore accento personalizzabile
(adattato automaticamente per restare leggibile su sfondi chiari o scuri).
Il controllo Musica legge la
sessione SMTC attiva di Windows e supporta play/pausa, brano precedente e
successivo. La scheda PC Stats mostra CPU e memoria RAM e, quando disponibile,
utilizzo, temperatura e VRAM della GPU NVIDIA. Il tab Musica include un
equalizzatore a dieci bande con preset salvati localmente; se Equalizer APO è
installato, NotchUI applica i valori tramite la sua configurazione.
Il pannello Musica può mostrare i testi da LRCLIB: per la ricerca invia
all'API il titolo e l'artista del brano corrente, memorizzando i risultati
in cache solo in memoria.

## Installer standalone per Windows

Per creare l'installer NSIS (e MSI, se disponibile) con il backend incluso,
installa i prerequisiti di sviluppo e poi esegui:

```powershell
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm run release:win
```

Il comando compila il backend Python 3.12 in un sidecar Windows senza console
e lo include nel bundle Tauri. Gli installer si trovano in
`src-tauri\target\release\bundle\`. Sul PC di destinazione non servono Python,
Node.js, Rust o Tauri; Windows WebView2 resta il runtime della UI nativa.
NotchUI avvia il backend in release e offre dalla System Tray i comandi per
mostrare/nascondere l'isola, abilitare l'avvio con Windows e uscire.

I tag `v*` pubblicati su GitHub avviano la build automatica e allegano
l'installer NSIS `.exe` a una GitHub Release.
