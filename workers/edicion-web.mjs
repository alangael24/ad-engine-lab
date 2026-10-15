import { getEdicion, postEdicion } from '../src/edicion.js';
import { onRequestPost as edicionWorker } from '../functions/api/edicion-worker.js';

// Worker propio de /edicion/ (rutas: /edicion*, /api/edicion*, /assets/edicion*), igual que regalos:
// se despliega sin volver a desplegar Pages. El resto del sitio sigue en Pages.
export const EDICION_ASSETS = ['edicion.js', 'edicion.css', 'edicion-lp.css', 'edicion-plans.js', 'edicion-pedido.js', 'edicion-pedidos.js', 'edicion-video.js'];
const ASSETS = new Set(EDICION_ASSETS.map(f => `/assets/${f}`));
// Página de inicio y página privada del pedido.
const PAGES = { '/edicion': '/edicion/', '/edicion/': '/edicion/', '/edicion/index.html': '/edicion/',
  '/edicion/p': '/edicion/p/', '/edicion/p/': '/edicion/p/', '/edicion/p/index.html': '/edicion/p/',
  // Página del anuncio "de esto a esto" (mismo pago y contenido real que la portada).
  '/edicion/crecer': '/edicion/crecer/', '/edicion/crecer/': '/edicion/crecer/', '/edicion/crecer/index.html': '/edicion/crecer/',
  // Página para negocios (resultado de Lidia Day Spa).
  '/edicion/negocio': '/edicion/negocio/', '/edicion/negocio/': '/edicion/negocio/', '/edicion/negocio/index.html': '/edicion/negocio/' };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), context = { request, env, waitUntil: p => ctx.waitUntil(p) };
    if (url.pathname === '/api/edicion') {
      if (request.method === 'GET') return getEdicion(context);
      if (request.method === 'POST') return postEdicion(context);
      return new Response(null, { status: 405 });
    }
    if (url.pathname === '/api/edicion-worker') {
      return request.method === 'POST' ? edicionWorker(context) : new Response(null, { status: 405 });
    }
    const page = PAGES[url.pathname];
    // Videos de ejemplo de la portada (/edicion/media/*.mp4|jpg).
    const media = /^\/edicion\/media\/[a-z0-9-]+\.(mp4|jpg)$/.test(url.pathname);
    if (!page && !media && !ASSETS.has(url.pathname)) return new Response('No encontrado.', { status: 404 });
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    if (page && !url.pathname.endsWith('/') && !url.pathname.endsWith('.html')) return Response.redirect(new URL(page + url.search, url), 308);
    const res = await env.ASSETS.fetch(page ? new Request(new URL(page, url), request) : request);
    // Safari (iPhone) solo reproduce videos si el servidor responde por rangos (206).
    const rango = media && /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
    if (rango && res.ok) {
      const cuerpo = new Uint8Array(await res.arrayBuffer()), total = cuerpo.length;
      let ini = rango[1] === '' ? Math.max(0, total - Number(rango[2])) : Number(rango[1]);
      let fin = rango[1] !== '' && rango[2] !== '' ? Math.min(Number(rango[2]), total - 1) : total - 1;
      if (ini > fin || ini >= total) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${total}` } });
      return new Response(request.method === 'HEAD' ? null : cuerpo.slice(ini, fin + 1), { status: 206, headers: {
        'content-type': res.headers.get('content-type') || 'video/mp4', 'content-range': `bytes ${ini}-${fin}/${total}`,
        'content-length': String(fin - ini + 1), 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
    }
    const headers = new Headers(res.headers);
    headers.set('x-content-type-options', 'nosniff');
    // La página del pedido es privada: sin indexar y sin mandar la URL a otros sitios.
    headers.set('referrer-policy', page === '/edicion/p/' ? 'no-referrer' : 'strict-origin-when-cross-origin');
    if (page === '/edicion/p/') headers.set('x-robots-tag', 'noindex, nofollow');
    // Páginas y scripts siempre se revalidan: tras un despliegue nunca se mezclan versiones.
    headers.set('cache-control', media ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate');
    if (media) headers.set('accept-ranges', 'bytes');
    return new Response(res.body, { status: res.status, headers });
  },
};
