/**
 * Robot 3C · service worker.
 * Solo guarda la pantalla (HTML, ícono, manifest) para que la app abra sin internet.
 * Los pedidos al servidor NUNCA se guardan: siempre van en vivo.
 */
// v5 (09/12/2026): el nombre cambia para que al activarse se borre la caché anterior.
// Hacía falta porque la versión vieja guardaba cualquier respuesta del propio sitio,
// incluidas las 404, y una vez guardada se podía volver a servir aunque el archivo ya
// estuviera bien. Con el nombre nuevo, lo que haya quedado mal se tira.
// v6 (14/12/2026): entran las dos librerías del PDF. Antes no estaban acá, así que cada vez
// que se tocaba Compartir había que bajar 564 KB en vivo; ahora quedan guardadas de una vez.
var CACHE = 'robot3c-v15';
// Con la misma versión en la dirección que pide index.html: si no coincide, la copia
// guardada no se usa nunca y la app no abre bien sin internet.
var ARCHIVOS = ['./', './index.html', './config.js?v=01-37', './proforma.js?v=01-41',
                './importaciones.js?v=03-09', './cajachica.js?v=01-04', './manifest.json', './icono-192.png',
                './icono-512.png', './logo-jc-blanco.png'];
// Las dos librerías del PDF: 564 KB que no hacen falta para abrir la app. Van aparte porque
// si alguna no bajara, no tiene que frenar la instalación entera.
var EXTRAS = ['./vendor/html2canvas.min.js?v=01-00', './vendor/jspdf.umd.min.js?v=01-00',
              './vendor/pdf-lib.min.js?v=01-00', './vendor/macro-cr0967.pdf?v=01-00'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(ARCHIVOS).then(function () {
      return Promise.all(EXTRAS.map(function (u) { return c.add(u).catch(function () {}); }));
    });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  // todo lo que no sea esta misma página (servidor, Google) pasa de largo
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then(function (r) {
      // Solo se guarda lo que vino bien. Antes se guardaba cualquier cosa: si una
      // dirección daba 404 -por ejemplo durante un despliegue- ese 404 quedaba en la
      // caché y se devolvía más adelante como si fuera la respuesta buena.
      if (r && r.ok && r.status === 200) {
        var copia = r.clone();
        caches.open(CACHE).then(function (c) { c.put(e.request, copia); }).catch(function () {});
      }
      return r;
    }).catch(function () {
      return caches.match(e.request).then(function (r) {
        if (r) return r;
        // La pantalla entera se devuelve SOLO cuando lo que se pedía era una pantalla. Antes
        // se devolvía para cualquier cosa: un <script> que no bajaba recibía el HTML de la
        // app, y el error del navegador no tenía nada que ver con el problema de verdad
        // (14/12/2026).
        if (e.request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
