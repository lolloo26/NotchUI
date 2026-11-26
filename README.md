# NotchUI

Overlay desktop personale per Windows, realizzato con Tauri v2, Rust e Angular.
L'app resta locale: non richiede account, cloud o servizi remoti.

## Avvio in sviluppo

Prerequisiti: Node.js, npm, Rust con target MSVC e Microsoft C++ Build Tools.

```powershell
npm install
npm run tauri:dev
```

La build di produzione si avvia con `npm run tauri:build`.

## Struttura

- `src/`: interfaccia Angular standalone e stili.
- `src-tauri/`: finestra overlay, posizionamento e rilevamento del puntatore Windows.
- `backend/`: riservata al backend locale della fase successiva.

La finestra nativa resta fissa a 600 × 320 punti logici; il rilevamento del puntatore
usa coordinate fisiche del monitor per gestire correttamente il ridimensionamento DPI.
Le sezioni Musica, Mensola, Appunti e Stats sono attualmente segnaposto.
