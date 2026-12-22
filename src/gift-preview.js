import { GIFT_EMOTIONS, GIFT_OCCASIONS, GIFT_RELATIONSHIPS } from '../assets/gift-model.js';
import { dispatchGiftModalAction } from './gift-pipeline.js';
import { signed } from './studio.js';

const DEFAULT_TEXT_MODELS = ['gemini-helium', 'gemini-2.5-flash', 'gemini-2.0-flash'];
const DEFAULT_POSTER_MODELS = ['gemini-nano-banana-3', 'gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image'];
const MAX_PREVIEWS_PER_IP_DAY = 3;
const WEB_PREVIEW_MS = 150_000;

export function usesGeminiWebPoster(env = {}) {
  const mode = String(env?.GIFT_POSTER_PROVIDER || env?.GIFT_IMAGE_PROVIDER || '').trim().toLowerCase();
  if (mode && mode !== 'default' && mode !== 'api' && mode !== 'gemini_web') {
    throw Error('GIFT_POSTER_PROVIDER_INVALID');
  }
  return mode === 'gemini_web';
}

const PIXAR_POSTER_STYLE_GUARD =
  'Full-bleed edge-to-edge vertical 3:4 high-likeness modern Disney/Pixar 3D animated theatrical movie poster ' +
  '(Encanto / Coco / Tangled feature-film CGI aesthetic — NOT chibi, NOT Turning Red bulbous-nose caricature), ' +
  'filling 100% of the image canvas from corner to corner. Natural realistic stylized feature-film proportions ' +
  '(approx 1:5.5-1:6 head-to-body ratio, authentic facial structure, expressive sparkling eyes — NOT anime, ' +
  'polished Pixar/Disney 3D CGI skin shading, fine sculpted hair strands, tactile woven fabrics and jewelry). ' +
  'STRICTLY FULL-BLEED ARTWORK: ZERO white borders, ZERO margins, ZERO polaroid frames, ZERO letterbox bars, ' +
  'ZERO studio logos, ZERO watermarks, ZERO split screen.';

let cachedStyleAnchorB64 = null;

async function loadStyleAnchorB64(env, { fetchImpl = fetch } = {}) {
  if (cachedStyleAnchorB64) return cachedStyleAnchorB64;
  const base = String(env?.APP_URL || 'https://creativerushai.com').replace(/\/$/, '');
  try {
    const res = await fetchImpl(`${base}/assets/style/pixar_style_anchor.jpg`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length < 1000) return null;
    cachedStyleAnchorB64 = bytesToBase64(buf);
    return cachedStyleAnchorB64;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    binary += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function cleanText(value, maxLen = 280) {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function titleCaseName(value, maxLen = 60) {
  const clean = cleanText(value, maxLen);
  if (!clean) return '';
  const smallWords = new Set(['y', 'e', 'de', 'del', 'la', 'las', 'el', 'los']);
  return clean
    .split(' ')
    .map((word, idx) => {
      const lower = word.toLocaleLowerCase('es-MX');
      if (idx > 0 && smallWords.has(lower)) return lower;
      return word.charAt(0).toLocaleUpperCase('es-MX') + word.slice(1);
    })
    .join(' ');
}

function stripJsonFences(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('```')) return s;
  return s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
}

function mimeToExt(mime) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  return 'png';
}

export function buildPosterTitleSpec(fields = {}, movieTitle = '', tagline = '') {
  const recipient = titleCaseName(fields.recipient || '', 40);
  const additional = titleCaseName(fields.additionalNames || fields.names || '', 60);
  const rawMovieTitle = cleanText(movieTitle || '', 120);
  let mainTitle = '';
  if (recipient && additional && !/[,;]|\by\b/i.test(additional) && `${recipient} & ${additional}`.length <= 26) {
    mainTitle = `${recipient} & ${additional}`;
  } else if (rawMovieTitle && rawMovieTitle.length <= 34) {
    mainTitle = rawMovieTitle;
  } else if (recipient && `La historia de ${recipient}`.length <= 34) {
    mainTitle = `La historia de ${recipient}`;
  } else {
    mainTitle = 'Nuestra Historia';
  }
  const rawTag = cleanText(tagline || '', 120);
  const subtitle =
    rawTag && rawTag.length >= 10 && rawTag.length <= 44
      ? rawTag
      : 'Algunas historias parecen película';
  return { mainTitle, subtitle };
}

export function buildFallbackPreviewCopy(fields = {}) {
  const recipient = titleCaseName(fields.recipient || 'alguien especial', 60) || 'Alguien Especial';
  const additional = titleCaseName(fields.additionalNames || fields.names || '', 80);
  const relationLabel = GIFT_RELATIONSHIPS[fields.relationship] || '';
  const occasionLabel = GIFT_OCCASIONS[fields.occasion] || 'Un momento especial';
  const emotionLabel = GIFT_EMOTIONS[fields.emotion] || 'Amor';
  const memory1 = cleanText(fields.memory1 || '', 240);
  const memory2 = cleanText(fields.memory2 || '', 180);
  const message = cleanText(fields.message || '', 220);

  const titleByOccasion = {
    anniversary: `Nuestra historia, ${recipient}`,
    birthday: `El año de ${recipient}`,
    thanks: `Gracias por tanto, ${recipient}`,
    family: `Los recuerdos con ${recipient}`,
    pregnancy: `Una nueva historia para ${recipient}`,
    reunion: `Volver a encontrarnos`,
    memorial: `Siempre contigo, ${recipient}`,
    other: `La película de ${recipient}`,
  };
  const movieTitle = cleanText(titleByOccasion[fields.occasion] || `La película de ${recipient}`, 48);
  const castLine = additional ? `${recipient} y ${additional}` : recipient;
  const tagline = cleanText(`Una película animada dedicada a ${castLine}`, 76);

  const memorySnippet = memory1
    ? memory1.slice(0, 145).replace(/[.,;:\s]+$/, '')
    : `los recuerdos que hicieron única su historia`;
  const synopsis = cleanText(
    `Un cortometraje animado 3D inspirado en sus momentos reales: desde ${memorySnippet}${memory2 ? ', pasando por esos detalles que solo ustedes entienden,' : ''} hasta la dedicatoria final que preparaste para ${recipient}.`,
    260,
  );

  const openingBeat = cleanText(
    message
      ? `«Hay momentos que se quedan para siempre... y esta es la historia que quería regalarte, ${recipient}.»`
      : `«No fue un día cualquiera. Fue el momento que lo cambió todo para nosotros, ${recipient}.»`,
    190,
  );

  const moodHints = {
    love: 'magical romantic twilight colonial plaza or terrace at dusk with warm hanging fairy lights, glowing floating lanterns, soft golden-violet sky and warm bokeh sparkles',
    gratitude: 'warm sunlit colonial plaza at golden hour with blooming flowers, glowing lanterns, and heartfelt cinematic warmth',
    nostalgia: 'dreamy golden-violet twilight town terrace with warm string lights, soft glowing windows, and gentle floating light particles',
    joy: 'vibrant festive warm twilight plaza with glowing fairy lights, colorful warm bokeh lanterns, and joyful golden cinematic lighting',
  };
  const mood = moodHints[fields.emotion] || moodHints.love;

  const familyExtras = cleanText(fields.familyExtras || '', 240);
  const includeKids = fields.includeKids === 'yes';
  const includePets = fields.includePets === 'yes';
  const includeCats = fields.includeCats === 'yes';
  const extrasHint = [includeKids && 'their children', includePets && 'their beloved dog(s)', includeCats && 'their beloved cat(s)'].filter(Boolean).join(', ');

  const posterPrompt = [
    `Medium-close waist-up theatrical movie poster framing featuring ${recipient}${additional ? ` and ${additional}` : ''}${relationLabel ? ` (${relationLabel})` : ''}${extrasHint ? ` together with ${extrasHint}${familyExtras ? ` (${familyExtras})` : ''}` : ''} standing close together side-by-side, looking straight toward the camera with warm, radiant, natural smiles.`,
    memory1
      ? `Set them against a breathtaking magical cinematic background subtly inspired by this real memory: "${memory1}", with atmosphere: ${mood}.`
      : `Set them against a breathtaking magical cinematic background: ${mood}.`,
    `Leave clean balanced space in the bottom 20% for the integrated 3D theatrical movie title.`,
    PIXAR_POSTER_STYLE_GUARD,
  ]
    .filter(Boolean)
    .join(' ');

  return { movieTitle, tagline, synopsis, openingBeat, posterPrompt };
}

export async function generateStoryTeaser(env, fields, photos = [], { fetchImpl = fetch } = {}) {
  const fallback = buildFallbackPreviewCopy(fields);
  const apiKey = String(env?.GEMINI_API_KEY || '').trim();
  if (!apiKey) return fallback;

  const models = [
    String(env?.GIFT_PREVIEW_TEXT_MODEL || '').trim(),
    ...DEFAULT_TEXT_MODELS,
  ].filter(Boolean);

  const recipient = titleCaseName(fields.recipient, 80);
  const additional = titleCaseName(fields.additionalNames || fields.names || '', 120);
  const relationship = GIFT_RELATIONSHIPS[fields.relationship] || 'Persona especial';
  const occasion = GIFT_OCCASIONS[fields.occasion] || 'Otra ocasión';
  const emotion = GIFT_EMOTIONS[fields.emotion] || 'Amor';
  const memory1 = cleanText(fields.memory1, 300);
  const memory2 = cleanText(fields.memory2, 300);
  const memory3 = cleanText(fields.memory3, 300);
  const familyExtras = cleanText(fields.familyExtras, 240);
  const includeKids = fields.includeKids === 'yes';
  const includePets = fields.includePets === 'yes';
  const includeCats = fields.includeCats === 'yes';
  const message = cleanText(fields.message, 300);
  const avoid = cleanText(fields.avoid, 160);
  const photoLabels = (photos || []).map((p) => cleanText(p.label, 80)).filter(Boolean);

  const prompt = [
    'Eres director creativo de películas animadas 3D tipo Pixar para regalos personales en español de México.',
    'A partir de los datos REALES del cliente, responde SOLO JSON válido con exactamente estas 5 claves:',
    '{"movieTitle":"...","tagline":"...","synopsis":"...","openingBeat":"...","posterPrompt":"..."}',
    '',
    'REGLAS ESTRICTAS:',
    '- NO inventes hechos biográficos, fechas, hijos, bodas ni lugares que el cliente no mencionó.',
    '- NO menciones Navidad ni fechas festivas salvo que el cliente lo haya escrito explícitamente.',
    '- movieTitle: título cinematográfico emotivo en español con capitalización correcta en nombres propios (máx 42 caracteres, sin comillas).',
    '- tagline: subtítulo emotivo y corto para el póster de cine en español (máx 42 caracteres, ej. "Algunas historias parecen película").',
    '- synopsis: 2 frases cálidas en español describiendo cómo cobrará vida su historia conectando sus recuerdos reales (máx 230 caracteres).',
    '- openingBeat: 1 o 2 frases breves en primera persona (narración de apertura que dé escalofríos, máx 170 caracteres).',
    '- posterPrompt: descripción en INGLÉS de un escenario mágico y cinematográfico de fondo (estilo Disney/Pixar Encanto / Coco, atardecer cálido, luces colgantes, faroles o paisaje acorde al recuerdo real del cliente) donde los protagonistas están en plano medio (de la cintura hacia arriba) abrazados o juntos mirando directo a cámara con sonrisas radiantes, con espacio limpio en el 20% inferior para el título 3D.',
    '',
    `Destinatario: ${recipient}`,
    additional ? `Otros protagonistas: ${additional}` : '',
    (includeKids || includePets || includeCats || familyExtras)
      ? `Hijos, perros y/o gatos a incluir: ${[includeKids && 'hijos', includePets && 'perro(s)', includeCats && 'gato(s)'].filter(Boolean).join(', ')}${familyExtras ? ` — ${familyExtras}` : ''}`
      : '',
    `Relación: ${relationship}`,
    `Ocasión: ${occasion}`,
    `Emoción principal: ${emotion}`,
    `Recuerdo 1: ${memory1}`,
    memory2 ? `Recuerdo 2: ${memory2}` : '',
    memory3 ? `Recuerdo 3: ${memory3}` : '',
    message ? `Dedicatoria final: ${message}` : '',
    avoid ? `Evitar estrictamente: ${avoid}` : '',
    photoLabels.length ? `Fotos subidas (quién aparece): ${photoLabels.join('; ')}` : 'Sin fotos subidas todavía.',
  ]
    .filter(Boolean)
    .join('\n');

  for (const model of [...new Set(models)]) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const generationConfig = {
        temperature: 0.7,
        maxOutputTokens: 1024,
        responseMimeType: 'application/json',
      };
      if (model.includes('helium')) {
        generationConfig.thinkingConfig = { thinkingLevel: 'MINIMAL' };
      } else if (model.includes('2.5')) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) continue;
      const payload = await res.json();
      const rawText =
        payload?.candidates?.[0]?.content?.parts
          ?.filter((p) => !p?.thought && typeof p?.text === 'string')
          .map((p) => p.text)
          .join('') || '';
      if (!rawText) continue;
      const parsed = JSON.parse(stripJsonFences(rawText));
      const movieTitle = cleanText(parsed.movieTitle || fallback.movieTitle, 48);
      const tagline = cleanText(parsed.tagline || fallback.tagline, 76);
      const synopsis = cleanText(parsed.synopsis || fallback.synopsis, 260);
      const openingBeat = cleanText(parsed.openingBeat || fallback.openingBeat, 195);
      let posterPrompt = cleanText(parsed.posterPrompt || fallback.posterPrompt, 900);
      if (!posterPrompt.toLowerCase().includes('encanto')) {
        posterPrompt = `${posterPrompt} ${PIXAR_POSTER_STYLE_GUARD}`;
      }
      return { movieTitle, tagline, synopsis, openingBeat, posterPrompt };
    } catch {
      // Try next text model or fall back deterministically.
    }
  }
  return fallback;
}

export function resolvePosterModelPlan(env = {}, draftId = '') {
  const envModel = String(env?.GIFT_POSTER_MODEL || env?.NANO_BANANA_MODEL || '').trim();
  const normalized = envModel.toLowerCase();
  if (normalized === 'ab' || normalized.startsWith('ab:')) {
    const firstHex = String(draftId || '').replace(/[^a-f0-9]/gi, '').slice(0, 1).toLowerCase();
    const bucket = firstHex ? parseInt(firstHex, 16) : Math.floor(Math.random() * 16);
    const isVariantB = bucket >= 8;
    return {
      abVariant: isVariantB ? 'B' : 'A',
      models: isVariantB
        ? ['gemini-2.5-flash-image', 'gemini-nano-banana-3', 'gemini-3.1-flash-image-preview']
        : ['gemini-nano-banana-3', 'gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image'],
    };
  }
  return {
    abVariant: null,
    models: [...new Set([envModel, ...DEFAULT_POSTER_MODELS].filter(Boolean))],
  };
}

export async function generatePosterImage(
  env,
  posterPrompt,
  referenceImages = [],
  { fetchImpl = fetch, draftId = '', posterTitle = '', posterSubtitle = '' } = {},
) {
  if (usesGeminiWebPoster(env)) throw Error('GIFT_PREVIEW_WEB_REQUIRES_QUEUE');
  const apiKey = String(env?.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw Error('GEMINI_API_KEY_MISSING');

  const { abVariant, models } = resolvePosterModelPlan(env, draftId);

  const parts = [];
  for (const ref of (referenceImages || []).slice(0, 3)) {
    if (!ref?.data) continue;
    parts.push({
      inlineData: {
        mimeType: ref.mimeType || 'image/jpeg',
        data: ref.data,
      },
    });
  }
  const hasMemoryPhotos = referenceImages.some((r) => String(r.label || '').toLowerCase().includes('recuerdo real'));
  const refList = referenceImages.map((r, i) => `photo ${i + 1}: ${cleanText(r.label || 'protagonist', 60)}`).join('; ');
  const identityHint = referenceImages.length
    ? hasMemoryPhotos
      ? `HIGHEST PRIORITY — MAXIMUM FACIAL LIKENESS: Study EVERY person in the main face reference photo (${refList}) carefully and preserve their EXACT recognizable real-world facial identity translated into polished modern Disney/Pixar 3D CGI feature-film characters (Encanto / Coco aesthetic, natural 1:5.5-1:6 proportions — NOT chibi, NOT bulbous-nose Turning Red caricature): preserve exact face shape, jawline, cheekbones, nose, eye shape, eyebrows, lips, smile, real age, body build, skin tone, hairstyle, glasses, hats, and jewelry. Draw the magical cinematic backdrop vibe from the attached 'Recuerdo real' memory photo(s). Use medium-close waist-up theatrical movie poster framing (keeping hats/hair uncropped) so faces are large, sharp, and immediately recognizable on mobile, with the protagonists looking straight toward the camera smiling warmly. `
      : `HIGHEST PRIORITY — MAXIMUM FACIAL LIKENESS: Study EVERY person in the attached reference photo(s) (${refList}) carefully and preserve their EXACT recognizable real-world facial identity translated into polished modern Disney/Pixar 3D CGI feature-film characters (Encanto / Coco aesthetic, natural 1:5.5-1:6 proportions — NOT chibi, NOT bulbous-nose Turning Red caricature): preserve each person's exact face shape, jawline, cheekbones, nose bridge and tip, eye shape, eyebrow thickness and arch, lip fullness, smile expression, real age, body build, skin tone, hairstyle, hair color, and hairline, as well as their exact outfits, glasses, hats, jewelry, belts, and accessories from the photo. Place them in a natural affectionate medium-close waist-up theatrical movie poster pose (keeping hats/hair fully uncropped) so BOTH faces are large, sharp, and immediately recognizable at first glance on a mobile screen, looking straight toward the camera with warm radiant smiles. Replace the background cleanly. `
    : '';
  const safeMainTitle = cleanText(posterTitle || 'Nuestra Historia', 34);
  const safeSubTitle = cleanText(posterSubtitle || 'Algunas historias parecen película', 44);
  const titleClause =
    `INTEGRATED 3D THEATRICAL MOVIE TITLE TYPOGRAPHY (CRITICAL — spell EXACTLY as written in Spanish, preserving all accents): ` +
    `Centered cleanly in the bottom 20% of the poster (without covering faces or chests), render sculpted warm creamy-gold 3D Disney/Pixar theatrical movie title lettering with deep warm burgundy-red 3D bevel extrusion and subtle magical golden glow: ` +
    `Main title (large, bold): "${safeMainTitle}". ` +
    `Subtitle directly underneath (smaller, crisp matching 3D lettering): "${safeSubTitle}". ` +
    `No other text, no studio logos, no watermarks, no borders. `;
  parts.push({ text: `${identityHint}${posterPrompt} ${titleClause}`.trim() });

  const errors = [];
  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const imageConfig = { aspectRatio: '3:4' };
    if (model.includes('3.1') || model.includes('nano-banana-3')) imageConfig.imageSize = '1K';
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            responseModalities: ['IMAGE'],
            imageConfig,
          },
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) {
        errors.push(`${model}:http_${res.status}`);
        continue;
      }
      const data = await res.json();
      for (const cand of data?.candidates || []) {
        for (const part of cand?.content?.parts || []) {
          const inline = part?.inlineData || part?.inline_data;
          if (inline?.data) {
            const mimeType = inline.mimeType || inline.mime_type || 'image/png';
            return {
              bytes: base64ToBytes(inline.data),
              mimeType,
              ext: mimeToExt(mimeType),
              model,
              abVariant,
            };
          }
        }
      }
      errors.push(`${model}:missing_image`);
    } catch (err) {
      errors.push(`${model}:${err?.name === 'TimeoutError' ? 'timeout' : err?.message || 'failed'}`);
    }
  }
  throw Error(`GIFT_PREVIEW_IMAGE_FAILED:${errors.join(';')}`);
}

async function downloadDraftPhotos(db, draft) {
  const photos = Array.isArray(draft?.photos) ? draft.photos.slice(0, 4) : [];
  if (!photos.length) return [];
  const loaded = await Promise.all(
    photos.map(async (p) => {
      try {
        const dl = await db.storage.from('studio-media').download(`gift-guests/${draft.id}/${p.id}`);
        if (dl.error || !dl.data) return null;
        const buf = new Uint8Array(await dl.data.arrayBuffer());
        return {
          id: p.id,
          label: p.label || '',
          mimeType: p.mime || 'image/jpeg',
          data: bytesToBase64(buf),
        };
      } catch {
        return null;
      }
    }),
  );
  return loaded.filter(Boolean);
}

export function normalizeGiftWhatsapp(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  let national = digits;
  if (digits.length === 12 && digits.startsWith('52')) national = digits.slice(2);
  else if (digits.length === 13 && digits.startsWith('521')) national = digits.slice(3);
  if (national.length !== 10) return '';
  if (/^(\d)\1{9}$/.test(national)) return '';
  if (national === '1234567890' || national === '0123456789' || national === '9876543210') return '';
  return `+52${national}`;
}

async function enforcePreviewRateLimit(db, env, draft) {
  const maxPerIp = Math.max(1, Number(env?.GIFT_PREVIEW_IP_DAILY_LIMIT || MAX_PREVIEWS_PER_IP_DAY));
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const q = await db
    .from('gift_guest_drafts')
    .select('id,fields')
    .eq('ip_hash', draft.ip_hash)
    .gte('created_at', since)
    .limit(20);
  if (q.error) throw q.error;
  const isUsedPreview = (row) => {
    const p = row.fields?._preview;
    return (
      row.id !== draft.id &&
      (p?.posterPath ||
        (p?.status === 'queued' &&
          p.provider === 'gemini_web' &&
          Date.now() - Date.parse(p.queuedAt || 0) < WEB_PREVIEW_MS))
    );
  };
  const count = (q.data || []).filter(isUsedPreview).length;
  if (count >= maxPerIp) {
    throw Error('GIFT_PREVIEW_LIMIT');
  }

  const normalizedWa = normalizeGiftWhatsapp(draft?.fields?.whatsapp);
  if (env?.GIFT_PREVIEW_REQUIRE_WHATSAPP !== 'false' && !normalizedWa) {
    throw Error('GIFT_WHATSAPP_INVALID');
  }
  if (normalizedWa) {
    const qWa = await db
      .from('gift_guest_drafts')
      .select('id,fields')
      .eq('fields->>whatsapp', normalizedWa)
      .gte('created_at', since)
      .limit(10);
    const waCount = (qWa.data || []).filter(isUsedPreview).length;
    if (!qWa.error && waCount >= maxPerIp) {
      throw Error('GIFT_PREVIEW_LIMIT');
    }
  }
}

async function saveDraftPreviewMeta(db, draft, previewMeta) {
  const nextFields = { ...(draft.fields || {}), _preview: previewMeta };
  const up = await db.from('gift_guest_drafts').update({ fields: nextFields }).eq('id', draft.id);
  if (up.error) throw up.error;
  draft.fields = nextFields;
  return previewMeta;
}

export async function readDraftPreview(db, draft) {
  const p = draft?.fields?._preview;
  if (!p) return { ready: false, pending: false };
  if (p.posterPath) {
    const posterUrl = await signed(db, 'studio-media', p.posterPath, false);
    return {
      ready: true,
      cached: true,
      movieTitle: p.movieTitle,
      tagline: p.tagline,
      synopsis: p.synopsis,
      openingBeat: p.openingBeat,
      posterUrl,
      model: p.model || null,
      generatedAt: p.generatedAt || null,
    };
  }
  if (p.status === 'queued') {
    const ageMs = Date.now() - Date.parse(p.queuedAt || 0);
    const web = p.provider === 'gemini_web';
    const maxAge = web ? WEB_PREVIEW_MS : 120000;
    if (Number.isFinite(ageMs) && ageMs < maxAge) {
      return { ready: false, pending: true, ...(web ? { timeoutMs: WEB_PREVIEW_MS } : {}) };
    }
    if (web) return { ready: false, pending: false, error: 'GIFT_PREVIEW_TIMEOUT' };
  }
  if (p.status === 'failed') {
    return { ready: false, pending: false, error: p.error || 'GIFT_PREVIEW_FAILED' };
  }
  return { ready: false, pending: false };
}

export async function generateOrGetDraftPreview(db, env, draft, { fetchImpl = fetch, waitUntil = null } = {}) {
  const existing = await readDraftPreview(db, draft);
  if (existing.ready || existing.pending) return existing;

  await enforcePreviewRateLimit(db, env, draft);

  const hasGemini = Boolean(String(env?.GEMINI_API_KEY || '').trim());
  const hasModal = String(env?.MODAL_ORCHESTRATOR_URL || '').trim().startsWith('https://');
  const useWebPoster = usesGeminiWebPoster(env);

  if (useWebPoster) {
    if (!hasModal) throw Error('GIFT_PREVIEW_UNAVAILABLE');
    let copy = buildFallbackPreviewCopy(draft.fields || {});
    if (hasGemini) {
      try {
        copy = await generateStoryTeaser(env, draft.fields || {}, draft.photos || [], { fetchImpl });
      } catch (err) {
        console.warn('[gift-preview] teaser text fallback for web poster:', err?.message || err);
      }
    }
    const queuedMeta = {
      status: 'queued',
      queuedAt: new Date().toISOString(),
      provider: 'gemini_web',
      attemptId: crypto.randomUUID(),
      movieTitle: copy.movieTitle,
      tagline: copy.tagline,
      synopsis: copy.synopsis,
      openingBeat: copy.openingBeat,
    };
    // Atomically claim this draft so two simultaneous tabs only queue one Chrome generation.
    const prev = draft.fields?._preview?.attemptId;
    const fields = { ...(draft.fields || {}), _preview: queuedMeta };
    const claimBase = db
      .from('gift_guest_drafts')
      .update({ fields })
      .eq('id', draft.id)
      .is('fields->_preview->>posterPath', null);
    const claim = await (prev
      ? claimBase.eq('fields->_preview->>attemptId', prev)
      : claimBase.is('fields->_preview->>attemptId', null)
    )
      .select('id')
      .maybeSingle();
    if (claim.error) throw claim.error;
    if (!claim.data) {
      return {
        ready: false,
        pending: true,
        timeoutMs: WEB_PREVIEW_MS,
        movieTitle: copy.movieTitle,
        tagline: copy.tagline,
        synopsis: copy.synopsis,
        openingBeat: copy.openingBeat,
      };
    }
    draft.fields = fields;

    const dispatched = await dispatchGiftModalAction(
      env,
      'gift_draft_preview',
      {
        draftId: draft.id,
        posterProvider: 'gemini_web',
        attemptId: queuedMeta.attemptId,
        posterPrompt: copy.posterPrompt || '',
      },
      { fetchImpl },
    );
    if (!dispatched.dispatched) {
      await saveDraftPreviewMeta(db, draft, {
        ...queuedMeta,
        status: 'failed',
        error: dispatched.reason || 'MODAL_OFFLINE',
      });
      throw Error('GIFT_PREVIEW_UNAVAILABLE');
    }
    return {
      ready: false,
      pending: true,
      timeoutMs: WEB_PREVIEW_MS,
      movieTitle: copy.movieTitle,
      tagline: copy.tagline,
      synopsis: copy.synopsis,
      openingBeat: copy.openingBeat,
    };
  }

  if (hasGemini) {
    const [referenceImages, copy] = await Promise.all([
      downloadDraftPhotos(db, draft),
      generateStoryTeaser(env, draft.fields || {}, draft.photos || [], { fetchImpl }),
    ]);

    let posterPath = null;
    let posterUrl = null;
    let model = null;
    let abVariant = null;
    let mimeType = null;

    try {
      const titleSpec = buildPosterTitleSpec(draft.fields || {}, copy.movieTitle, copy.tagline);
      const img = await generatePosterImage(env, copy.posterPrompt, referenceImages, {
        fetchImpl,
        draftId: draft.id,
        posterTitle: titleSpec.mainTitle,
        posterSubtitle: titleSpec.subtitle,
      });
      posterPath = `gift-guests/${draft.id}/preview-poster.${img.ext}`;
      const up = await db.storage
        .from('studio-media')
        .upload(posterPath, img.bytes, { contentType: img.mimeType, upsert: true });
      if (up.error) throw up.error;
      posterUrl = await signed(db, 'studio-media', posterPath, false);
      model = img.model;
      abVariant = img.abVariant || null;
      mimeType = img.mimeType;
    } catch (imgErr) {
      console.error('[gift-preview] poster image failed:', imgErr?.message || imgErr);
      if (hasModal) {
        const queuedMeta = {
          status: 'queued',
          queuedAt: new Date().toISOString(),
          movieTitle: copy.movieTitle,
          tagline: copy.tagline,
          synopsis: copy.synopsis,
          openingBeat: copy.openingBeat,
        };
        await saveDraftPreviewMeta(db, draft, queuedMeta);
        const job = dispatchGiftModalAction(env, 'gift_draft_preview', {
          draftId: draft.id,
        }).catch(() => ({ dispatched: false }));
        if (typeof waitUntil === 'function') waitUntil(job);
        else await job;
        return {
          ready: false,
          pending: true,
          movieTitle: copy.movieTitle,
          tagline: copy.tagline,
          synopsis: copy.synopsis,
          openingBeat: copy.openingBeat,
        };
      }
      throw imgErr;
    }

    const previewMeta = {
      status: 'ready',
      movieTitle: copy.movieTitle,
      tagline: copy.tagline,
      synopsis: copy.synopsis,
      openingBeat: copy.openingBeat,
      posterPath,
      mimeType,
      model,
      ...(abVariant ? { abVariant } : {}),
      generatedAt: new Date().toISOString(),
    };
    await saveDraftPreviewMeta(db, draft, previewMeta);
    return {
      ready: true,
      cached: false,
      movieTitle: copy.movieTitle,
      tagline: copy.tagline,
      synopsis: copy.synopsis,
      openingBeat: copy.openingBeat,
      posterUrl,
      model,
      ...(abVariant ? { abVariant } : {}),
      generatedAt: previewMeta.generatedAt,
    };
  }

  if (hasModal) {
    const fallback = buildFallbackPreviewCopy(draft.fields || {});
    const queuedMeta = {
      status: 'queued',
      queuedAt: new Date().toISOString(),
      movieTitle: fallback.movieTitle,
      tagline: fallback.tagline,
      synopsis: fallback.synopsis,
      openingBeat: fallback.openingBeat,
    };
    await saveDraftPreviewMeta(db, draft, queuedMeta);
    const dispatched = await dispatchGiftModalAction(env, 'gift_draft_preview', {
      draftId: draft.id,
    });
    if (!dispatched.dispatched) {
      await saveDraftPreviewMeta(db, draft, { status: 'failed', error: dispatched.reason || 'MODAL_OFFLINE' });
      throw Error('GIFT_PREVIEW_UNAVAILABLE');
    }
    return {
      ready: false,
      pending: true,
      movieTitle: fallback.movieTitle,
      tagline: fallback.tagline,
      synopsis: fallback.synopsis,
      openingBeat: fallback.openingBeat,
    };
  }

  // Graceful degraded fallback if neither Gemini nor Modal is configured (local dev)
  const fallback = buildFallbackPreviewCopy(draft.fields || {});
  return {
    ready: true,
    cached: false,
    textOnly: true,
    movieTitle: fallback.movieTitle,
    tagline: fallback.tagline,
    synopsis: fallback.synopsis,
    openingBeat: fallback.openingBeat,
    posterUrl: null,
  };
}
