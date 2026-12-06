# Crocchio

Stanze di chat nel browser, peer-to-peer. Crei una stanza, mandi il link, chiacchierate. Niente account e niente backend: gira tutto su GitHub Pages.

**Prova:** https://its-me-mayday.github.io/Crocchio/

## Cosa fa

- **Stanze con un link:** il codice (`#volpe-allegra-42`) sta nell'indirizzo. "Invita" mostra un QR code, il link da copiare e, sul telefono, il pulsante Condividi.
- **Password facoltativa:** chi entra deve conoscerla, altrimenti non riesce a collegarsi agli altri. Il link segnala soltanto che la stanza è protetta (`/lock`), la password non c'è dentro.
- **Foto e file:** dal pulsante graffetta, incollando o trascinando. Le foto vengono ridimensionate a 1600 px prima dell'invio e c'è una barra di avanzamento. Il limite è in `config.js`.
- **Proprietario della stanza:** chi la crea ha la 👑. Il link contiene la sua chiave pubblica (`codice~ID`), quindi nessuno può spacciarsi per lui. Solo il proprietario può espellere qualcuno dal pannello delle persone e riammetterlo. L'espulsione è firmata e vale per tutti; chi viene espulso non rientra da quel dispositivo, mentre da una finestra in incognito sì: per una stanza davvero chiusa serve una nuova stanza con password. Il proprietario resta tale quando rientra dallo stesso browser.
- **Temi della stanza:** 🎨 Classico, Tramonto, Mare, Notte, Bosco, Pizzeria, Neve, Disco, uguali per tutti, alcuni con un'animazione di sfondo.
- **Reazioni e risposte:** con una pressione lunga sul messaggio (sul computer tasto destro o doppio clic) si sceglie un'emoji, si risponde o si copia il testo.
- **Chi c'è e chi scrive:** avatar, ingressi e uscite, "sta scrivendo…".
- **Stato della connessione:** sotto il nome della stanza; se dopo 20 secondi non trovi nessuno, l'app spiega cosa provare.
- **Riconnessione automatica** quando torna la rete o il telefono si risveglia, senza perdere la conversazione.
- **Notifiche del browser**, da attivare nel pannello delle persone.
- **Installabile come app (PWA):** dal browser del telefono, "Aggiungi alla schermata Home".
- **Stanze recenti** in homepage.

I messaggi stanno solo in memoria. Chi entra dopo riceve dagli altri gli ultimi 200 messaggi e le ultime 20 foto o file sotto i 5 MB; quando escono tutti, la stanza sparisce.

## Come funziona

- `index.html` contiene l'app: niente build e niente dipendenze da installare.
- `vendor/trystero.js` è [Trystero](https://github.com/dmotz/trystero) 0.27.0 e `vendor/qrcode.js` è [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.5.2, entrambi impacchettati con esbuild (da Trystero si esportano `joinRoom`, `getRelaySockets` e `roles`) (licenze MIT in `vendor/`).
- I browser si trovano tramite relay pubblici Nostr, che servono solo a scambiarsi le offerte WebRTC, cifrate con una chiave ricavata da codice e password della stanza. Poi messaggi e file viaggiano direttamente tra i browser su data channel WebRTC, cifrati con DTLS.
- `sw.js` tiene in cache l'app per aprirla anche offline e gestisce i clic sulle notifiche. Quando cambi un file in cache, aumenta `VERSION`.

## Server TURN (consigliato)

Su alcune reti (4G con NAT restrittivi, Wi-Fi aziendali o scolastici) due browser non riescono a collegarsi direttamente. Un server TURN fa da ponte. Si configura in `config.js`:

- **Metered / Open Relay (gratis, 20 GB al mese):** crea un account su dashboard.metered.ca, prendi l'API key dalla pagina TURN Server e metti l'URL in `TURN_CREDENTIALS_URL`.
- **coturn sul tuo server:** aggiungi l'indirizzo e le credenziali in `TURN_SERVERS`.

Tutto quello che sta in `config.js` è pubblico, quindi usa credenziali pensate per il browser.

## Aggiornare le librerie

```sh
npm i trystero@<versione> qrcode-generator@<versione>
echo 'export { joinRoom, getRelaySockets, roles } from "trystero";' > entry.mjs
echo 'import qrcode from "qrcode-generator"; export default qrcode;' > qr.mjs
npx esbuild entry.mjs --bundle --format=esm --minify --target=es2020 --outfile=vendor/trystero.js
npx esbuild qr.mjs --bundle --format=esm --minify --target=es2020 --outfile=vendor/qrcode.js
```
