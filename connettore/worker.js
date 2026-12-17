/* Il nostro ricettario — collegamento con Claude
   Un piccolo servizio Cloudflare Workers: riceve le ricette da Claude (protocollo MCP) e le tiene
   finché i telefoni le scaricano. Richiede: un KV chiamato RICETTARIO e un segreto chiamato TOKEN.
   Indirizzi:  https://<tuo-worker>.workers.dev/<TOKEN>/mcp    (da incollare in Claude)
               https://<tuo-worker>.workers.dev/<TOKEN>/inbox  (usato dall'app)
   Avvisi di scadenza della dispensa (facoltativi): aggiungi nel Worker un Cron Trigger "0 7 * * *"
   (ogni mattina alle 8, ora italiana d'inverno). Il servizio riceve solo le DATE in cui c'è qualcosa
   in scadenza, mai i nomi dei prodotti, e quel giorno manda al telefono una "sveglia" senza contenuto:
   il testo dell'avviso lo compone il telefono. Le chiavi per le notifiche le crea da solo, nel KV.
   Promemoria serale di Formichina (facoltativo): aggiungi un secondo Cron Trigger "0 * * * *" (ogni ora).
   Il servizio riceve solo l'indirizzo di notifica del telefono e l'ora scelta (18-23), mai cifre o spese:
   a quell'ora (ora italiana) manda una "sveglia" vuota e il testo lo compone Formichina sul telefono. */

const TTL = 60 * 60 * 24 * 180;           /* le ricette restano 180 giorni */
const MAX_INBOX = 40;
const CORS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-max-age': '86400'};
const SERVER = {name: 'ricettario', version: '1.0.0'};
const INSTRUCTIONS = 'Collegamento al ricettario di famiglia. Quando l’utente chiede di aggiungere, salvare o mandare una ricetta al ricettario, leggi prima la ricetta da testo, immagini o pagina web e poi usa aggiungi_ricetta. Non inventare dati mancanti.';

const TOOLS = [
  {name: 'aggiungi_ricetta',
   description: 'Invia una ricetta al ricettario di famiglia: comparirà sul telefono dell’utente, che potrà accettarla o scartarla. Usala solo quando l’utente lo chiede. Leggi la ricetta dal testo, dalle immagini o dalla pagina fornita; non inventare nulla: se un dato manca lascialo vuoto. Scrivi in italiano. Titolo breve, senza emoji e senza tutto maiuscolo. Ingredienti: una voce per riga con quantità e unità metriche (g, ml, cucchiai); converti tazze e once in g o ml. Passaggi: brevi, nell’ordine giusto, senza numerazione. Ignora hashtag, menzioni, inviti a seguire.',
   inputSchema: {type: 'object', properties: {
     titolo: {type: 'string', description: 'Nome del piatto'},
     descrizione: {type: 'string', description: 'Una o due frasi, facoltativa'},
     persone: {type: 'integer', description: 'Per quante persone, se indicato'},
     tempo: {type: 'string', description: 'Es. "30 minuti" o "1 ora e 20 minuti"; vuoto se non indicato'},
     ingredienti: {type: 'array', items: {type: 'string'}, description: 'Una voce per ingrediente, con la quantità'},
     passaggi: {type: 'array', items: {type: 'string'}, description: 'I passaggi in ordine'},
     note: {type: 'string', description: 'Consigli o varianti dell’autore, facoltativo'},
     fonte: {type: 'string', description: 'Link o autore della ricetta, se noto'}},
    required: ['titolo', 'ingredienti', 'passaggi']},
   annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false}},
  {name: 'ricette_inviate',
   description: 'Elenca le ricette mandate di recente al ricettario (titolo e data), per evitare doppioni o rispondere a “cosa ho mandato?”.',
   inputSchema: {type: 'object', properties: {}},
   annotations: {readOnlyHint: true, openWorldHint: false}},
  {name: 'annulla_ricetta_inviata',
   description: 'Toglie dall’app una ricetta mandata per errore, se l’utente non l’ha ancora salvata o scartata. Passa il titolo esatto (vedi ricette_inviate).',
   inputSchema: {type: 'object', properties: {titolo: {type: 'string'}}, required: ['titolo']},
   annotations: {readOnlyHint: false, destructiveHint: true, openWorldHint: false}}
];

const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), {status, headers: {'content-type': 'application/json; charset=utf-8', ...CORS, ...extra}});
const text = (s, status = 200) => new Response(s, {status, headers: {'content-type': 'text/plain; charset=utf-8', ...CORS}});

function sameToken(a, b){
  if(typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0; for(let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const str = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const list = (v, maxItems, maxLen) => (Array.isArray(v) ? v : []).map(x => str(String(x == null ? '' : x), maxLen)).filter(Boolean).slice(0, maxItems);

function cleanRecipe(a){
  a = a || {};
  const n = parseInt(a.persone, 10);
  const r = {title: str(a.titolo, 120).replace(/^ricetta\s*:\s*/i, ''), description: str(a.descrizione, 400),
    servings: (n >= 1 && n <= 20) ? n : null, time: str(a.tempo, 60), ingredients: list(a.ingredienti, 60, 200),
    steps: list(a.passaggi, 40, 1200), note: [str(a.note, 1500), a.fonte ? 'Fonte: ' + str(a.fonte, 300) : ''].filter(Boolean).join('\n')};
  if(!r.title) throw new Error('Manca il titolo.');
  if(!r.ingredients.length) throw new Error('Mancano gli ingredienti.');
  if(!r.steps.length) throw new Error('Mancano i passaggi.');
  return r;
}

async function inbox(env){
  let arr = [];
  try { arr = JSON.parse((await env.RICETTARIO.get('inbox')) || '[]'); } catch(e) { arr = []; }
  const limit = Date.now() - TTL * 1000;
  return (Array.isArray(arr) ? arr : []).filter(x => x && x.title && (!x.sent || Date.parse(x.sent) > limit)).slice(-MAX_INBOX);
}
async function saveInbox(env, arr){ await env.RICETTARIO.put('inbox', JSON.stringify(arr.slice(-MAX_INBOX)), {expirationTtl: TTL}); }

async function callTool(env, name, args){
  const ok = t => ({content: [{type: 'text', text: t}]});
  const err = t => ({content: [{type: 'text', text: t}], isError: true});
  try{
    if(name === 'aggiungi_ricetta'){
      const r = cleanRecipe(args);
      const cur = await inbox(env);
      const dup = cur.find(x => x.title.toLowerCase() === r.title.toLowerCase());
      r.id = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 7);
      r.sent = new Date().toISOString();
      cur.push(r);
      await saveInbox(env, cur);
      return ok('Ricetta “' + r.title + '” inviata al ricettario (' + r.ingredients.length + ' ingredienti, ' + r.steps.length + ' passaggi). Comparirà nell’app, in Io → Collegamento a Claude, da accettare.' + (dup ? ' Attenzione: ne era già stata inviata una con lo stesso titolo.' : ''));
    }
    if(name === 'ricette_inviate'){
      const cur = await inbox(env);
      if(!cur.length) return ok('Nessuna ricetta inviata di recente.');
      return ok(cur.map(x => '• ' + x.title + ' (' + String(x.sent || '').slice(0, 10) + ')').join('\n'));
    }
    if(name === 'annulla_ricetta_inviata'){
      const t = str(args && args.titolo, 120).toLowerCase();
      const cur = await inbox(env);
      const hit = cur.filter(x => x.title.toLowerCase() === t);
      if(!hit.length) return err('Non trovo una ricetta con quel titolo tra quelle inviate.');
      await saveInbox(env, cur.filter(x => x.title.toLowerCase() !== t));
      return ok('Tolta: ' + hit[0].title + '.');
    }
    return err('Strumento sconosciuto.');
  }catch(e){ return err(e && e.message ? e.message : 'Errore.'); }
}


/* ---------- avvisi di scadenza (Web Push senza contenuto, firmato VAPID) ---------- */
const PUSH_TTL = 60 * 60 * 24 * 120;     /* un telefono che non si fa sentire per 120 giorni viene dimenticato */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com|android\.googleapis\.com)$/;
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = s => b64u(new TextEncoder().encode(s));
async function vapidKeys(env){
  let k = null;
  try { k = JSON.parse((await env.RICETTARIO.get('vapid')) || 'null'); } catch(e) { k = null; }
  if(k && k.pub && k.jwk) return k;
  const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
  k = {pub: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey)};
  await env.RICETTARIO.put('vapid', JSON.stringify(k));
  return k;
}
async function sendPush(env, endpoint){
  const k = await vapidKeys(env);
  const key = await crypto.subtle.importKey('jwk', k.jwk, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign']);
  const head = b64uStr(JSON.stringify({typ: 'JWT', alg: 'ES256'}));
  const body = b64uStr(JSON.stringify({aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://marcopigozzi99-prog.github.io/Ricettario/'}));
  const sig = await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, key, new TextEncoder().encode(head + '.' + body));
  const r = await fetch(endpoint, {method: 'POST', headers: {TTL: '43200', Urgency: 'normal', Authorization: 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + k.pub}});
  return r.status;
}
async function subId(endpoint){ return 'push:' + b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))).slice(0, 32); }
function goodEndpoint(e){
  try { const u = new URL(e); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && e.length < 1000; } catch(x) { return false; }
}
function romeToday(){
  try { return new Date().toLocaleDateString('sv-SE', {timeZone: 'Europe/Rome'}); }
  catch(e) { return new Date(Date.now() + 3600e3).toISOString().slice(0, 10); }
}
async function pushRoute(request, env, sub){
  if(sub === 'key' && request.method === 'GET') return json({key: (await vapidKeys(env)).pub});
  if(sub === 'sub' && (request.method === 'POST' || request.method === 'DELETE')){
    let b; try { b = await request.json(); } catch(e) { return json({error: 'JSON non valido'}, 400); }
    const endpoint = String((b && (b.endpoint || (b.sub && b.sub.endpoint))) || '');
    if(!goodEndpoint(endpoint)) return json({error: 'Indirizzo di notifica non valido'}, 400);
    const id = await subId(endpoint);
    if(request.method === 'DELETE'){ await env.RICETTARIO.delete(id); return json({ok: true}); }
    const dates = (Array.isArray(b.dates) ? b.dates : []).filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 120);
    await env.RICETTARIO.put(id, JSON.stringify({endpoint, dates, at: new Date().toISOString().slice(0, 10)}), {expirationTtl: PUSH_TTL});
    return json({ok: true, giorni: dates.length});
  }
  if(sub === 'sera' && (request.method === 'POST' || request.method === 'DELETE')){
    /* promemoria serale di Formichina: solo indirizzo del telefono e ora */
    let b; try { b = await request.json(); } catch(e) { return json({error: 'JSON non valido'}, 400); }
    const endpoint = String((b && b.endpoint) || '');
    if(!goodEndpoint(endpoint)) return json({error: 'Indirizzo di notifica non valido'}, 400);
    const id = 'sera:' + (await subId(endpoint)).slice(5);
    if(request.method === 'DELETE'){ await env.RICETTARIO.delete(id); return json({ok: true}); }
    const hour = parseInt(b.hour, 10);
    if(!(hour >= 18 && hour <= 23)) return json({error: 'Ora non valida'}, 400);
    await env.RICETTARIO.put(id, JSON.stringify({endpoint, hour, at: new Date().toISOString().slice(0, 10)}), {expirationTtl: PUSH_TTL});
    return json({ok: true, ora: hour});
  }
  if(sub === 'prova-sera' && request.method === 'POST'){
    /* manda subito la sveglia serale solo a questo telefono (per provare) */
    let b; try { b = await request.json(); } catch(e) { return json({error: 'JSON non valido'}, 400); }
    const endpoint = String((b && b.endpoint) || '');
    if(!goodEndpoint(endpoint)) return json({error: 'Indirizzo di notifica non valido'}, 400);
    const st = await sendPush(env, endpoint);
    return json({ok: st < 300, stato: st});
  }
  if(sub === 'prova' && request.method === 'POST'){
    /* manda subito una sveglia a tutti i telefoni iscritti (per provare) */
    return json({inviati: await runPush(env, true)});
  }
  return text('Non trovato', 404);
}
async function runPush(env, all){
  const today = romeToday();
  let cursor, sent = 0;
  do {
    const page = await env.RICETTARIO.list({prefix: 'push:', cursor});
    for(const key of page.keys){
      let v; try { v = JSON.parse((await env.RICETTARIO.get(key.name)) || 'null'); } catch(e) { v = null; }
      if(!v || !v.endpoint) continue;
      if(!all && !(v.dates || []).includes(today)) continue;
      try {
        const st = await sendPush(env, v.endpoint);
        if(st === 404 || st === 410) await env.RICETTARIO.delete(key.name);
        else if(st < 300) sent++;
      } catch(e) {}
    }
    cursor = page.list_complete ? null : page.cursor;
  } while(cursor);
  return sent;
}

function romeHour(){
  try { return parseInt(new Date().toLocaleString('en-GB', {timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23'}), 10); }
  catch(e) { return (new Date().getUTCHours() + 1) % 24; }
}
async function runEvening(env){
  const hour = romeHour();
  if(hour < 18 || hour > 23) return 0;
  let cursor, sent = 0;
  do {
    const page = await env.RICETTARIO.list({prefix: 'sera:', cursor});
    for(const key of page.keys){
      let v; try { v = JSON.parse((await env.RICETTARIO.get(key.name)) || 'null'); } catch(e) { v = null; }
      if(!v || !v.endpoint || v.hour !== hour) continue;
      try {
        const st = await sendPush(env, v.endpoint);
        if(st === 404 || st === 410) await env.RICETTARIO.delete(key.name);
        else if(st < 300) sent++;
      } catch(e) {}
    }
    cursor = page.list_complete ? null : page.cursor;
  } while(cursor);
  return sent;
}

async function rpc(env, msg){
  const id = msg && msg.id;
  const isNote = !msg || id === undefined || id === null;
  const reply = result => ({jsonrpc: '2.0', id, result});
  const fail = (code, message) => ({jsonrpc: '2.0', id: id === undefined ? null : id, error: {code, message}});
  if(!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Richiesta non valida');
  switch(msg.method){
    case 'initialize': {
      const want = msg.params && msg.params.protocolVersion;
      const ok = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
      return reply({protocolVersion: ok.indexOf(want) !== -1 ? want : ok[1], capabilities: {tools: {listChanged: false}}, serverInfo: SERVER, instructions: INSTRUCTIONS});
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({tools: TOOLS});
    case 'tools/call': return reply(await callTool(env, msg.params && msg.params.name, msg.params && msg.params.arguments));
    default:
      if(isNote) return null;                /* notifiche (es. notifications/initialized): nessuna risposta */
      return fail(-32601, 'Metodo non supportato');
  }
}

export default {
  async fetch(request, env){
    if(request.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS});
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if(!env.TOKEN || !env.RICETTARIO) return text('Servizio non configurato: mancano TOKEN o RICETTARIO.', 500);
    if(parts.length === 0) return text('Il nostro ricettario — collegamento con Claude. Servizio attivo.');
    if(!sameToken(parts[0], env.TOKEN)) return text('Non trovato', 404);
    const route = parts[1] || '';
    if(route === 'inbox' && request.method === 'GET') return json({recipes: await inbox(env)});
    if(route === 'push') return pushRoute(request, env, parts[2] || '');
    if(route === 'mcp'){
      if(request.method === 'GET' || request.method === 'DELETE') return text('Metodo non consentito', 405);
      if(request.method !== 'POST') return text('Metodo non consentito', 405);
      let body; try { body = await request.json(); } catch(e) { return json({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'JSON non valido'}}, 400); }
      if(Array.isArray(body)){
        const out = (await Promise.all(body.map(m => rpc(env, m)))).filter(Boolean);
        return out.length ? json(out) : new Response(null, {status: 202, headers: CORS});
      }
      const out = await rpc(env, body);
      return out ? json(out) : new Response(null, {status: 202, headers: CORS});
    }
    return text('Non trovato', 404);
  },
  async scheduled(event, env, ctx){
    if(!env.RICETTARIO) return;
    /* "0 * * * *" = ogni ora: promemoria serale di Formichina; l'altro (0 7 * * *) = scadenze della dispensa */
    if(event && event.cron === '0 * * * *') ctx.waitUntil(runEvening(env));
    else ctx.waitUntil(runPush(env, false));
  }
};
