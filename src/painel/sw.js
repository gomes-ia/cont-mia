// Service worker do app: guarda a "casca" (tela, icone, manifesto) para abrir rapido e mostrar
// algo mesmo sem rede. Dados e notas NUNCA passam por aqui: tudo em /api/ vai sempre para a rede,
// porque uma nota fiscal nao pode ser montada com dado velho guardado.
const VERSAO = 'contmia-v1';
const CASCA = ['/', '/icone.svg', '/manifest.webmanifest'];

self.addEventListener('install', (evento) => {
  evento.waitUntil(caches.open(VERSAO).then((cache) => cache.addAll(CASCA)));
  self.skipWaiting();
});

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches
      .keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n !== VERSAO).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (evento) => {
  const pedido = evento.request;
  const url = new URL(pedido.url);
  if (pedido.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // rede primeiro (a tela sempre atualizada); cache so quando a rede falha
  evento.respondWith(
    fetch(pedido)
      .then((resposta) => {
        const copia = resposta.clone();
        caches.open(VERSAO).then((cache) => cache.put(pedido, copia));
        return resposta;
      })
      .catch(() => caches.match(pedido).then((guardada) => guardada || caches.match('/'))),
  );
});
