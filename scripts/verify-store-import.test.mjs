import test from 'node:test';
import assert from 'node:assert/strict';
import * as storeImport from '../src/store-import.js';
import {
  storeUrl,
  publicAddress,
  publicFetch,
  plain,
  landingSource,
  extractWebsiteContext,
  parseStore,
  inspectStore,
  imageToken,
  tokenData,
  postStoreImport,
} from '../src/store-import.js';

function makeMockRequest(routes) {
  return async (url) => {
    const href = String(url);
    if (href.startsWith('https://cloudflare-dns.com/dns-query')) {
      const parsed = new URL(href);
      const name = parsed.searchParams.get('name');
      const type = parsed.searchParams.get('type');
      const dnsEntry = routes.dns?.[name];
      const ips = dnsEntry?.[type] ?? (type === 'A' ? ['93.184.216.34'] : []);
      const answerType = type === 'AAAA' ? 28 : 1;
      return new Response(
        JSON.stringify({ Answer: ips.map((data) => ({ type: answerType, data })) }),
        { status: 200, headers: { 'content-type': 'application/dns-json' } }
      );
    }
    const route = routes.pages?.[href];
    if (!route) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    return new Response(route.body, {
      status: route.status ?? 200,
      headers: { 'content-type': route.contentType ?? 'text/html; charset=utf-8', ...(route.headers || {}) },
    });
  };
}

test('backward compatibility: all existing exports plus extractWebsiteContext exist and work', async () => {
  const expectedExports = [
    'storeUrl',
    'publicAddress',
    'publicFetch',
    'plain',
    'landingSource',
    'extractWebsiteContext',
    'parseStore',
    'inspectStore',
    'imageToken',
    'tokenData',
    'postStoreImport',
  ];
  for (const name of expectedExports) {
    assert.equal(typeof storeImport[name], 'function', `Expected export ${name} to be a function`);
  }

  assert.equal(plain('<p>Hola &amp; <b>adi&oacute;s</b><script>alert(1)</script></p>'), 'Hola & adiós');

  const landing = landingSource(
    '<html><body><nav>Menu</nav><main><h1>Titulo</h1><p>Texto principal de prueba.</p></main><footer>Pie</footer></body></html>',
    'https://tienda.example.com/p',
    'Titulo'
  );
  assert.equal(landing.url, 'https://tienda.example.com/p');
  assert.equal(landing.title, 'Titulo');
  assert.match(landing.text, /Texto principal de prueba/);
  assert.doesNotMatch(landing.text, /Menu/);
  assert.doesNotMatch(landing.text, /Pie/);
  assert.equal(landing.truncated, false);

  const env = { SUPABASE_SERVICE_ROLE_KEY: 'test-secret-key-for-hmac' };
  const token = await imageToken('https://cdn.example.com/photo.jpg', 'user-123', env);
  const decoded = await tokenData(token, 'user-123', env);
  assert.equal(decoded.url, 'https://cdn.example.com/photo.jpg');
  assert.equal(decoded.user, 'user-123');
  assert.ok(decoded.assetId);

  await assert.rejects(() => tokenData(token, 'other-user', env), { code: 'STORE_IMAGE' });
  await assert.rejects(() => tokenData(token + 'tampered', 'user-123', env), { code: 'STORE_IMAGE' });
  assert.equal(typeof postStoreImport, 'function');
});

test('Shopify / JSON-LD product with offers, rating, and variant image deduplication', () => {
  const url = 'https://vitalglow.example.com/products/colageno-marino';
  const html = `<!doctype html>
  <html lang="es">
    <head>
      <title>Colágeno Marino Hidrolizado | VitalGlow</title>
      <meta property="og:site_name" content="VitalGlow" />
      <meta property="og:type" content="product" />
      <meta name="description" content="Colágeno marino hidrolizado con ácido hialurónico y vitamina C para piel firme y articulaciones fuertes." />
      <script src="https://cdn.shopify.com/s/files/1/app.js"></script>
      <script type="application/ld+json">
        [
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "VitalGlow"
          },
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Colágeno Marino Hidrolizado - 300g",
            "description": "Fórmula pura sin azúcar con péptidos de colágeno tipo I y III. Resultados visibles en 4 semanas.",
            "url": "https://vitalglow.example.com/products/colageno-marino?variant=101",
            "image": [
              "https://cdn.shopify.com/s/files/1/colageno-front.jpg?width=120",
              "https://cdn.shopify.com/s/files/1/colageno-lifestyle.jpg?width=600"
            ],
            "offers": {
              "@type": "Offer",
              "price": "599.00",
              "priceCurrency": "MXN",
              "availability": "https://schema.org/InStock"
            },
            "aggregateRating": {
              "@type": "AggregateRating",
              "ratingValue": "4.9",
              "reviewCount": "418"
            }
          },
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "Colágeno Marino Hidrolizado",
            "url": "https://vitalglow.example.com/products/colageno-marino?variant=102",
            "image": [
              "https://cdn.shopify.com/s/files/1/colageno-front.jpg?width=1400",
              "https://cdn.shopify.com/s/files/1/colageno-lifestyle.jpg?width=100"
            ],
            "offers": {
              "@type": "Offer",
              "price": "599.00",
              "priceCurrency": "MXN"
            }
          }
        ]
      </script>
    </head>
    <body>
      <header>
        <nav>
          <h2>Menú</h2>
          <ul>
            <li><a href="/">Inicio</a></li>
            <li><a href="/collections/all">Tienda</a></li>
          </ul>
        </nav>
      </header>
      <main>
        <h1>Colágeno Marino Hidrolizado Premium</h1>
        <p>Recupera la elasticidad de tu piel con péptidos de alta absorción, 100% orgánico y sin azúcar añadida.</p>
        <h2>Beneficios comprobados</h2>
        <ul>
          <li>Absorción rápida en menos de 20 minutos con vitamina C</li>
          <li>Sin azúcar, sin gluten y 100% orgánico certificado</li>
          <li>Envío gratis a todo México en pedidos desde hoy</li>
          <li>Garantía de satisfacción de 30 días o devolución total</li>
        </ul>
        <h3>Calidad certificada FDA</h3>
        <p>Fabricado en instalaciones registradas ante la FDA con ingredientes limpios.</p>
      </main>
      <footer>
        <h3>Legal</h3>
        <ul><li><a href="/privacy">Política de privacidad</a></li></ul>
      </footer>
    </body>
  </html>`;

  // Default sales: false MUST still extract websiteContext and NOT attach salesSource
  const res = parseStore(html, url);
  assert.equal(res.products.length, 1, 'Variants on same product page should merge into 1 product');
  assert.equal(res.products[0].name, 'Colágeno Marino Hidrolizado');
  assert.equal(res.products[0].salesSource, undefined, 'salesSource must stay omitted when sales is false');
  assert.ok(res.products[0].adContext, 'adContext should be attached on page product');

  // Variant photo dedup: keeps width=1400 for front and width=600 for lifestyle
  assert.deepEqual(res.products[0].images, [
    'https://cdn.shopify.com/s/files/1/colageno-front.jpg?width=1400',
    'https://cdn.shopify.com/s/files/1/colageno-lifestyle.jpg?width=600',
  ]);

  // websiteContext always extracted
  const ctx = res.websiteContext;
  assert.ok(ctx);
  assert.equal(ctx.brand, 'VitalGlow');
  assert.equal(ctx.title, 'Colágeno Marino Hidrolizado Premium');
  assert.deepEqual(ctx.price, { amount: 599, currency: 'MXN', formatted: '$599 MXN' });
  assert.equal(ctx.pageType, 'product_page');
  assert.ok(ctx.summary.length > 20);
  assert.ok(ctx.headings.includes('Colágeno Marino Hidrolizado Premium'));
  assert.ok(ctx.headings.includes('Beneficios comprobados'));
  assert.ok(!ctx.headings.includes('Legal'), 'Footer headings must be stripped');
  assert.ok(!ctx.headings.includes('Menú'), 'Nav headings must be stripped');
  assert.ok(ctx.benefits.some((b) => /Absorción rápida/i.test(b)));
  assert.ok(!ctx.benefits.some((b) => /Política de privacidad|Inicio/i.test(b)));

  // Trust signals include JSON-LD aggregateRating + Spanish guarantees/certs
  const trustJoined = ctx.trustSignals.join(' | ');
  assert.match(trustJoined, /4\.9\/5 \(418 reseñas\)/);
  assert.match(trustJoined, /env[ií]o gratis/i);
  assert.match(trustJoined, /garant[ií]a|30 d[ií]as|devoluci[oó]n/i);
  assert.match(trustJoined, /FDA/i);
  assert.match(trustJoined, /sin az[uú]car|org[aá]nico/i);

  assert.ok(ctx.promptContext.length > 100 && ctx.promptContext.length <= 1800);
  assert.match(ctx.promptContext, /VitalGlow/);
  assert.match(ctx.promptContext, /\$599 MXN/);

  // Verify sales: true still preserves salesSource
  const resSales = parseStore(html, url, { sales: true });
  assert.ok(resSales.products[0].salesSource);
  assert.equal(resSales.products[0].salesSource.url, url);
});

test('Service / landing page without Product schema (clinic) works even when sales: false', () => {
  const url = 'https://clinicalumina.example.com/blanqueamiento-led';
  const html = `<!doctype html>
  <html lang="es">
    <head>
      <title>Blanqueamiento Dental LED | Clínica Lumina</title>
      <meta property="og:site_name" content="Clínica Lumina" />
      <meta property="og:image" content="https://clinicalumina.example.com/media/og-sonrisa.jpg" />
      <meta name="description" content="Blanqueamiento dental LED en una sola sesión de 45 minutos en CDMX sin sensibilidad." />
    </head>
    <body>
      <header>
        <nav class="site-nav">
          <img src="https://clinicalumina.example.com/logo.png" class="logo" width="120" height="40" />
          <ul>
            <li><a href="/">Inicio</a></li>
            <li><a href="/tratamientos">Tratamientos</a></li>
            <li><a href="/contacto">Contacto</a></li>
          </ul>
        </nav>
        <section class="hero">
          <h1>Sonrisa hasta 6 tonos más blanca en 45 minutos</h1>
          <p>Tratamiento profesional con tecnología LED fría desde $1,499 MXN. Sin dolor ni sensibilidad.</p>
          <img class="hero-banner" src="https://clinicalumina.example.com/media/hero-led.webp" width="1280" height="720" alt="Sesión LED" />
          <img src="https://clinicalumina.example.com/icons/pixel.png" width="16" height="16" alt="" />
        </section>
      </header>
      <main>
        <h2>¿Qué incluye tu sesión?</h2>
        <ul>
          <li><strong>Valoración digital:</strong> Escaneo 3D previo con especialistas certificados</li>
          <li><strong>Gel desensibilizante:</strong> Fórmula clínica aprobada por FDA y COFEPRIS</li>
          <li><strong>Garantía de 30 días:</strong> Retoque sin costo si no ves el cambio esperado</li>
        </ul>
        <h2>Más de +2,500 pacientes felices</h2>
        <p>Agenda tu cita hoy con pago seguro y meses sin intereses.</p>
      </main>
      <footer>
        <h3>Sucursales</h3>
        <ul><li><a href="/aviso-privacidad">Aviso de privacidad</a></li></ul>
      </footer>
    </body>
  </html>`;

  const res = parseStore(html, url, { sales: false });
  assert.equal(res.products.length, 1, 'Non-Shopify service page must populate a single usable product entry');

  const p = res.products[0];
  assert.equal(p.brand, 'Clínica Lumina');
  assert.match(p.name, /Blanqueamiento Dental LED/);
  assert.match(p.description, /45 minutos/);
  assert.ok(p.images.includes('https://clinicalumina.example.com/media/og-sonrisa.jpg'));
  assert.ok(p.images.includes('https://clinicalumina.example.com/media/hero-led.webp'));
  assert.ok(!p.images.some((src) => /pixel\.png|logo\.png/.test(src)), 'Tiny icons and nav logos must be filtered');
  assert.ok(typeof p.adContext === 'string' && p.adContext.length > 80 && p.adContext.length <= 1800);
  assert.equal(p.salesSource, undefined);

  const ctx = res.websiteContext;
  assert.equal(ctx.brand, 'Clínica Lumina');
  assert.equal(ctx.title, 'Sonrisa hasta 6 tonos más blanca en 45 minutos');
  assert.deepEqual(ctx.price, { amount: 1499, currency: 'MXN', formatted: '$1,499 MXN' });
  assert.equal(ctx.pageType, 'service_landing');
  assert.ok(ctx.headings.includes('¿Qué incluye tu sesión?'));
  assert.ok(!ctx.headings.includes('Sucursales'));
  assert.equal(ctx.benefits.length, 3);
  assert.ok(ctx.benefits.some((b) => /Escaneo 3D/i.test(b)));
  const trustJoined = ctx.trustSignals.join(' | ');
  assert.match(trustJoined, /FDA|COFEPRIS/i);
  assert.match(trustJoined, /Garant[ií]a de 30 d[ií]as/i);
  assert.match(trustJoined, /meses sin intereses|pago seguro/i);
  assert.ok(ctx.promptContext.length <= 1800);
});

test('SaaS landing page classifies as saas_app and extracts USD price, benefits, trust signals, and compact promptContext', () => {
  const url = 'https://flowpilot.example.com/';
  const html = `<!doctype html>
  <html>
    <head>
      <title>FlowPilot — Automatización CRM</title>
      <meta name="description" content="Plataforma SaaS que automatiza tu seguimiento de leads por WhatsApp y correo." />
      <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"SoftwareApplication","name":"FlowPilot","offers":{"@type":"AggregateOffer","lowPrice":"29.99","priceCurrency":"USD"}}
      </script>
    </head>
    <body>
      <main>
        <h1>Automatiza tus ventas sin perder un solo lead</h1>
        <p>Conecta tu dashboard con integraciones API y workflows en minutos. Desde $29.99 USD al mes.</p>
        <h2>Todo lo que tu equipo necesita</h2>
        <ul>
          <li>Integraciones nativas vía API con HubSpot, Stripe y WhatsApp</li>
          <li>Dashboard en tiempo real con métricas de conversión</li>
          <li>Prueba gratis de 14 días sin tarjeta de crédito</li>
          <li>Seguridad empresarial con cumplimiento SOC 2 y cancela cuando quieras</li>
        </ul>
      </main>
    </body>
  </html>`;

  const ctx = extractWebsiteContext(html, url);
  assert.equal(ctx.brand, 'FlowPilot');
  assert.equal(ctx.pageType, 'saas_app');
  assert.deepEqual(ctx.price, { amount: 29.99, currency: 'USD', formatted: '$29.99 USD' });
  assert.ok(ctx.benefits.length >= 3);
  const trustJoined = ctx.trustSignals.join(' | ');
  assert.match(trustJoined, /Prueba gratis/i);
  assert.match(trustJoined, /SOC 2/i);
  assert.match(trustJoined, /cancela cuando quieras/i);
  assert.ok(ctx.promptContext.length <= 1800);
});

test('Barbershop landing page without og:image falls back to hero <img> and preserves spacing in nested <li> blocks', () => {
  const url = 'https://barberiaroma.example.com/';
  const html = `<!doctype html>
  <html lang="es">
    <head>
      <title>Barbería Roma Norte</title>
    </head>
    <body>
      <main>
        <h1>Corte clásico y ritual de toalla caliente</h1>
        <p>Reserva tu lugar en Roma Norte. Corte ejecutivo y perfilado de barba desde $29.99 con bebida incluida.</p>
        <img class="hero-photo" srcset="https://barberiaroma.example.com/img/silla-400.jpg 400w, https://barberiaroma.example.com/img/silla-1200.jpg 1200w" src="https://barberiaroma.example.com/img/silla-400.jpg" width="1200" height="800" alt="Silla de barbero" />
        <ul>
          <li><h3>Toalla caliente</h3><p>Aromaterapia con aceites esenciales orgánicos</p></li>
          <li><h3>Satisfacción garantizada</h3><p>Ajuste gratuito dentro de los primeros 7 días</p></li>
        </ul>
      </main>
    </body>
  </html>`;

  const res = parseStore(html, url);
  assert.equal(res.products.length, 1);
  assert.deepEqual(res.products[0].images, ['https://barberiaroma.example.com/img/silla-1200.jpg']);
  assert.deepEqual(res.websiteContext.price, { amount: 29.99, currency: '', formatted: '$29.99' });
  assert.equal(res.websiteContext.pageType, 'service_landing');
  assert.ok(res.websiteContext.benefits.includes('Toalla caliente Aromaterapia con aceites esenciales orgánicos'));
  assert.ok(res.websiteContext.trustSignals.some((s) => /Satisfacción garantizada/i.test(s)));
  assert.ok(res.products[0].adContext.includes('Barbería Roma Norte') || res.products[0].adContext.includes('Corte clásico'));
});

test('inspectStore handles Shopify catalog fallback and service landing pages with websiteContext', async () => {
  const shopUrl = 'https://tiendanorte.example.com/';
  const shopHtml = `<html><head><title>Tienda Norte</title><script src="https://cdn.shopify.com/s/files/1/theme.js"></script></head><body><main><h1>Ropa técnica para aventura</h1><p>Diseñada para montaña y ciudad con envío gratis.</p></main></body></html>`;
  const productsJson = JSON.stringify({
    products: [
      { title: 'Chamarra Alpina', body_html: '<p>Impermeable 3 capas.</p>', vendor: 'Tienda Norte', handle: 'chamarra-alpina', images: [{ src: 'https://cdn.shopify.com/s/files/1/chamarra.jpg' }], variants: [{ price: '1899.00' }] },
      { title: 'Mochila 30L', body_html: '<p>Ultraligera para trekking.</p>', vendor: 'Tienda Norte', handle: 'mochila-30l', images: [{ src: 'https://cdn.shopify.com/s/files/1/mochila.jpg' }], variants: [{ price: '1299.00' }] },
    ],
  });

  const request = makeMockRequest({
    pages: {
      [shopUrl]: { body: shopHtml },
      'https://tiendanorte.example.com/products.json?limit=12': { body: productsJson, contentType: 'application/json' },
    },
  });

  const result = await inspectStore(shopUrl, request);
  assert.equal(result.products.length, 2);
  assert.equal(result.websiteContext.pageType, 'store_catalog');
  assert.equal(result.websiteContext.brand, 'Tienda Norte');
  assert.equal(result.links, undefined);
  assert.equal(result.shopify, undefined);
  assert.ok(result.websiteContext.promptContext.includes('Chamarra Alpina'));
  assert.ok(result.websiteContext.promptContext.length <= 1800);
});

test('promptContext strictly enforces <= 1,800 chars ceiling on large pages', () => {
  const headings = Array.from({ length: 15 }, (_, i) => `<h2>Sección detallada número ${i + 1} con explicación extensa del beneficio comercial</h2>`).join('');
  const benefits = Array.from({ length: 15 }, (_, i) => `<li>Beneficio comprobado número ${i + 1} con garantía de 30 días, envío gratis y certificación FDA para todos los clientes que compran hoy mismo en nuestra tienda oficial.</li>`).join('');
  const html = `<html><head><title>SuperProducto</title></head><body><main><h1>SuperProducto Edición Especial</h1><p>${'Descripción muy larga de producto de alto rendimiento. '.repeat(12)}</p>${headings}<ul>${benefits}</ul></main></body></html>`;

  const ctx = extractWebsiteContext(html, 'https://super.example.com/products/mega');
  assert.ok(ctx.headings.length <= 12);
  assert.ok(ctx.benefits.length <= 10);
  assert.ok(ctx.promptContext.length <= 1800, `Expected promptContext <= 1800, got ${ctx.promptContext.length}`);
});

test('SSRF protection blocks localhost, private IPs, metadata endpoints, http://, and .internal', async () => {
  const blockedUrls = [
    'https://localhost/admin',
    'https://sub.localhost/secret',
    'https://127.0.0.1/internal',
    'https://169.254.169.254/latest/meta-data/',
    'http://tienda.example.com/products/uno',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://service.internal/api',
    'https://printer.local/status',
    'https://user:pass@tienda.example.com/',
    'https://tienda.example.com:8443/products/uno',
    'https://[::1]/secret',
  ];
  for (const bad of blockedUrls) {
    assert.throws(() => storeUrl(bad), { code: 'STORE_URL' }, `Expected storeUrl to reject ${bad}`);
  }

  // publicAddress checks
  assert.equal(publicAddress('93.184.216.34'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  for (const priv of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'fc00::1']) {
    assert.equal(publicAddress(priv), false, `Expected publicAddress(${priv}) to be false`);
  }

  // publicFetch blocks domains whose DNS resolves to private/metadata IPs
  const ssrfRequest = makeMockRequest({
    dns: {
      'evil-rebind.example.com': { A: ['169.254.169.254'], AAAA: [] },
    },
    pages: {
      'https://evil-rebind.example.com/': { body: '<html>secret</html>' },
    },
  });
  await assert.rejects(() => publicFetch('https://evil-rebind.example.com/', { request: ssrfRequest }), { code: 'STORE_URL' });
});
