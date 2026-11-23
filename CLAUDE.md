# Il nostro ricettario: regole per Claude

App web (PWA) del ricettario di famiglia di Marco Pigozzi: https://marcopigozzi99-prog.github.io/Ricettario/
Versione attuale: 2.x ("Cucina serale"), slogan "Cosa mangiamo stasera?". La usano Marco e la moglie, più altre famiglie con un account.

## Come parlare con Marco
- Sempre in italiano, con parole semplici. Spiega i compromessi tecnici senza gergo.
- Fatti separati dalle ipotesi. Dichiara sempre cosa non hai potuto provare ("non provato su un iPhone vero", "non provato con il tuo account Claude").
- Alla fine poche righe: cosa è cambiato, dove lo vede, cosa deve provare lui.

## Com'è fatta l'app
- `index.html` contiene tutto: interfaccia, codice e le ricette (JSON nel tag `<script id="data">`). È un file grande (circa 850 KB): modificalo con sostituzioni mirate, mai riscrivendolo intero.
- `nuova.html`: pagina ponte usata per il passaggio alla 2.0.
- `sw.js`: service worker. A ogni modifica pubblicata aumenta la versione della cache, altrimenti i telefoni restano sulla versione vecchia.
- `connettore/worker.js`: servizio Cloudflare personale di Marco per mandare ricette all'app chattando con Claude. È solo per la famiglia, non è una funzione commerciale.
- `photos/`: foto delle ricette (create con Gemini).
- `ricettario.docx`: il libro da cui nascono le ricette.
- Account e Famiglia: Firebase (email e password + Firestore con regole). Le regole si incollano nella console Firebase: Marco lo fa da sé, tu gli prepari il testo esatto.

## Regole sul contenuto
- Piatti a base di carne di maiale: al massimo 10 in tutto il ricettario. Pancetta, guanciale e prosciutto usati come condimento vanno bene.
- Stile delle ricette uniforme: descrizione di una riga, ingredienti con le quantità, passaggi numerati, tempo, porzioni, stagioni (P, E, A, I) quando servono.
- Forno: indica sempre statico e ventilato (es. "200°C, 180°C se ventilato").
- La pagina account si chiama "Account e Famiglia".
- "Sorprendimi" chiede prima primo o secondo; con il secondo propone anche un contorno.

## Decisioni già prese (non riproporle)
- Niente timer che suona fuori dall'app ("non ne vale la pena").
- Niente assistente IA con chiave API a pagamento condivisa, niente versione commerciale multi-utente per gli store per ora.
- Libro di ricette: l'app resta pubblica così com'è e l'ebook esce senza KDP Select.

## Prima di dire "fatto"
1. Prova con Playwright simulando iPhone e Android: home "Stasera", ricerca, una ricetta aperta, piano settimanale, lista della spesa, nessun errore nella console.
2. Se tocchi Account e Famiglia o la sincronizzazione, prova due "telefoni" insieme contro un finto Firebase.
3. Fai uno screenshot delle schermate toccate e guardalo.

## Pubblicare
- **Piccole correzioni** chieste da Marco: dopo le prove, commit e push su `main`.
- **Versioni nuove, funzioni nuove, cambi grafici**: ramo separato, prove complete, e push su `main` solo quando Marco dice "Pubblica".
- Messaggi di commit in italiano. Dopo il push controlla la pubblicazione di GitHub Pages con `gh run list -R marcopigozzi99-prog/Ricettario -L 1`.
- Mai password, chiavi o token nel repository: le chiavi Firebase web sono pubbliche per natura, ma niente segreti di Cloudflare o di altri servizi.

## Dopo una decisione
Le scelte di Marco vanno riportate anche nel vault Obsidian "Second Brain" (nota del progetto in `03 - Progetti/` e `07 - Decisioni e Log/Registro decisioni.md`). Se il vault non risponde, scrivile in `rapporti/da-riportare-nel-vault.md` nel repository `ventoverde-magazzino`.
