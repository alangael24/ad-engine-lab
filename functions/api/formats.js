/**
 * CreativeRush AI — Biblioteca de Formatos Ganadores de E-commerce API (`/api/formats`).
 *
 * GET /api/formats
 *   Query params:
 *     - id:          return a single format by canonical ID (404 if missing)
 *     - category:    ugc_native | direct_response | comparison | product_demo | social_proof | pattern_interrupt | story_drama | educational | authority
 *     - funnelStage: TOF | MOF | BOF
 *     - hasProduct:  true | false
 *     - q:           free-text search across name, tagline, framework, and tags
 */
import {
  AD_FORMATS,
  AD_FORMAT_CATEGORIES,
  AD_FORMAT_CATEGORY_LABELS,
  AD_FORMAT_FUNNEL_STAGES,
  getAdFormatById,
  listAdFormats,
} from '../../src/ad-formats.js';

function respond(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': status === 200 ? 'public, max-age=300' : 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const id = url.searchParams.get('id');
  if (id) {
    const format = getAdFormatById(id);
    if (!format) {
      return respond({ ok: false, code: 'FORMAT_NOT_FOUND', error: 'Formato no encontrado.' }, 404);
    }
    return respond({ ok: true, format });
  }

  const category = url.searchParams.get('category') || undefined;
  const funnelStage = url.searchParams.get('funnelStage') || undefined;
  const hasProduct = url.searchParams.get('hasProduct') ?? undefined;
  const search = url.searchParams.get('q') || undefined;

  const formats = listAdFormats({ category, funnelStage, hasProduct, search });

  return respond({
    ok: true,
    total: AD_FORMATS.length,
    count: formats.length,
    categories: AD_FORMAT_CATEGORIES.map((c) => ({
      id: c,
      label: AD_FORMAT_CATEGORY_LABELS[c] || c,
      count: AD_FORMATS.filter((f) => f.category === c).length,
    })),
    funnelStages: AD_FORMAT_FUNNEL_STAGES,
    formats,
  });
}
