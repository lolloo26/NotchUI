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

La build di produzione si avvia con `npm run tauri:build`; il comando ricompila
il sidecar Python e il frontend prima di creare il bundle. Installa prima le
dipendenze backend indicate sotto.
Per avviare soltanto il frontend e il backend locale, usa `npm run dev`.
Il server FastAPI principale ascolta esclusivamente su `127.0.0.1:8765`; lo stato
multimediale viene inviato su `/ws` quando cambia. Il server di upload ascolta
sulla rete locale alla porta `8766` soltanto mentre è attiva una sessione
"Ricevi dal telefono".

## Struttura

- `src/`: interfaccia Angular standalone e stili.
- `src-tauri/`: finestra overlay, posizionamento e rilevamento del puntatore Windows.
- `backend/`: API FastAPI locale, WebSocket e integrazione Windows SMTC.

La finestra nativa resta fissa a 600 × 320 punti logici; il rilevamento del puntatore
usa coordinate fisiche del monitor per gestire correttamente il ridimensionamento DPI.
La Mensola permette di aggiungere file con il pulsante `+` o trascinandoli
sull'overlay e salva i soli percorsi in `%LOCALAPPDATA%\NotchUI\shelf.json`:
i file originali non vengono copiati o modificati.
Gli elementi possono essere aperti, mostrati nella loro cartella o rimossi; quelli
spostati, rinominati o eliminati vengono indicati come non disponibili. Appunti resta
un segnaposto. Il controllo Musica legge la
sessione SMTC attiva di Windows e supporta play/pausa, brano precedente e
successivo. La scheda PC Stats mostra CPU e memoria RAM e, quando disponibile,
utilizzo, temperatura e VRAM della GPU NVIDIA. Il tab Musica include un
equalizzatore a dieci bande con preset salvati localmente; se Equalizer APO è
installato, NotchUI applica i valori tramite la sua configurazione.
Il pannello Musica può mostrare i testi da LRCLIB: per la ricerca invia
all'API il titolo e l'artista del brano corrente, memorizzando i risultati
in cache solo in memoria.

## Ricevi dal telefono

Dalla Mensola scegli **Ricevi dal telefono** e scansiona il codice QR con il
telefono. PC e telefono devono essere collegati alla stessa rete Wi-Fi. La
sessione è locale, non usa cloud o relay e scade automaticamente dopo 10 minuti;
puoi chiuderla in qualsiasi momento dall'app.

Se il telefono non riesce a collegarsi, consenti `notchui-backend.exe` sulle
reti private nel Firewall di Windows. Le reti Wi-Fi ospiti con isolamento dei
client possono impedire il trasferimento. I file ricevuti vengono salvati in
`%LOCALAPPDATA%\NotchUI\Ricevuti` e aggiunti automaticamente alla Mensola;
restano in quella cartella finché non li elimini.

## Installer standalone per Windows

Per creare l'installer NSIS (e MSI, se disponibile) con il backend incluso,
installa i prerequisiti di sviluppo e poi esegui:

```powershell
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm run release:win
```

Il comando compila il backend Python 3.12 in un sidecar Windows senza console
e lo include nel bundle Tauri. Gli installer MSI e NSIS si trovano in
`src-tauri\target\release\bundle\`. Sul PC di destinazione non servono Python,
Node.js, Rust o Tauri; Windows WebView2 resta il runtime della UI nativa.
NotchUI avvia il backend in release e offre dalla System Tray i comandi per
mostrare/nascondere l'isola, abilitare l'avvio con Windows e uscire.

I tag `v*` pubblicati su GitHub avviano la build automatica e allegano
l'installer NSIS `.exe` a una GitHub Release.
