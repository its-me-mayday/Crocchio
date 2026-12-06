# Crocchio

Stanze di chat nel browser, peer-to-peer. Crei una stanza, mandi il link, chiacchierate. Niente account e niente backend: gira tutto su GitHub Pages.

**Prova:** https://its-me-mayday.github.io/crocchio/

## Come funziona

- `index.html` contiene tutta l'app: niente build e niente dipendenze da installare.
- `vendor/trystero.js` è [Trystero](https://github.com/dmotz/trystero) 0.27.0, impacchettato in un solo modulo ES con esbuild (licenza MIT in `vendor/TRYSTERO-LICENSE`).
- I browser si trovano tramite relay pubblici Nostr, che servono solo a scambiarsi le offerte WebRTC, cifrate con una password ricavata dal codice della stanza. Poi i messaggi viaggiano direttamente tra i browser su data channel WebRTC, cifrati con DTLS.
- Il codice della stanza è nel link (`#volpe-allegra-42`): chi ha il link può entrare.
- I messaggi stanno solo in memoria. Quando entra qualcuno, chi è già nella stanza gli manda gli ultimi 200 messaggi; quando escono tutti, la stanza sparisce.

## Limiti

- Su reti molto chiuse (alcune reti aziendali, certi NAT simmetrici) due browser possono non riuscire a collegarsi senza un server TURN. Si può aggiungere con l'opzione `turnConfig` di `joinRoom`.
- È una mesh: ogni partecipante è collegato a tutti gli altri, quindi va bene per gruppi piccoli, non per centinaia di persone.

## Aggiornare Trystero

```sh
npm i trystero@<versione>
echo 'export { joinRoom } from "trystero";' > entry.mjs
npx esbuild entry.mjs --bundle --format=esm --minify --target=es2020 --outfile=vendor/trystero.js
```
