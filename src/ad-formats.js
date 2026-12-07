/**
 * CreativeRush AI — Proven Meta Ad Library Formats Catalog (13 Industry-Agnostic Formats).
 *
 * Derived from our 23-format top-impression Meta Ad Library benchmark and distilled
 * into 13 reusable, industry-agnostic creative blueprints adaptable to ANY brand,
 * product, or service.
 *
 * 100% Cloudflare Workers compatible (zero Node built-ins).
 */

export const AD_FORMATS = Object.freeze([
  Object.freeze({
    id: 'skeleton_bathroom_hook',
    name: 'Esqueleto 3D Surreal en Baño',
    category: 'pattern_interrupt',
    hasProduct: true,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_vendedor_dr_mx',
    recommendedStyleModule: 'skeleton_3d',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Interruptor visual surrealista con un esqueleto 3D en un baño cotidiano sosteniendo el producto.',
    hookPattern: 'Abre en 0-2s con un esqueleto 3D anatómico realista en el espejo del baño rompiendo el patrón del feed.',
    visualDirection:
      'Photorealistic 3D anatomical skeleton standing in a warmly lit everyday home bathroom mirror scene, holding or reaching for the real client product with verbatim packaging typography, natural smartphone realism blended with crisp CGI.',
    motionDirection:
      'Smooth fluid 24fps handheld smartphone motion, subtle confident gesture showing the product toward the lens, steady bathroom lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Pattern-interrupt hook with 3D skeleton reacting to the daily problem in the bathroom.',
      '3-10s: Reveal why conventional habits fail using visual exaggeration.',
      '10-22s: Introduce the client product clearly in hand with crisp readable label.',
      '22-30s: Direct benefit payoff and urgency CTA.',
    ]),
    bestFor: Object.freeze(['pattern-interrupt', 'suplementos', 'salud', 'cuidado-personal', 'ecommerce']),
  }),

  Object.freeze({
    id: 'warehouse_gloved_unboxing',
    name: 'Empaque POV en Bodega (Guantes Negros ASMR)',
    category: 'product_demo',
    hasProduct: true,
    recommendedEditingStyle: 'dynamic_product_promo',
    recommendedVoice: 'latam_explicadora_pro',
    recommendedStyleModule: 'producto_pro',
    recommendedImageEngine: 'nano_banana',
    tagline: 'POV táctil en bodega empacando pedidos reales con guantes de nitrilo negros, ritmo ágil y efecto ASMR.',
    hookPattern: 'Arranca en 0-2s con manos en guantes negros tomando el producto de una estantería repleta de pedidos.',
    visualDirection:
      'First-person POV overhead tabletop shot in a clean fulfillment warehouse, hands wearing matte black nitrile gloves unboxing and inspecting the client product with crystal-clear printed packaging label, crisp overhead studio LED lighting.',
    motionDirection:
      'Smooth fluid 24fps POV tactile unboxing motion, crisp deliberate hand placement of product and accessories into shipping box, steady lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: POV black-gloved hands grabbing the hero product off a stacked fulfillment shelf.',
      '3-12s: Rapid tactile close-ups highlighting build quality, texture, and included extras.',
      '12-22s: Proof of demand (packing multiple orders) + key differentiators.',
      '22-30s: Sealing the box with clear offer and shipping CTA.',
    ]),
    bestFor: Object.freeze(['ecommerce', 'unboxing', 'asmr', 'ofertas', 'social-proof']),
  }),

  Object.freeze({
    id: 'hospital_medical_drama',
    name: 'Drama Médico / Escena de Clínica',
    category: 'story_drama',
    hasProduct: false,
    recommendedEditingStyle: 'direct_response_dr',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Escena dramática en clínica o consultorio que eleva la urgencia del problema antes de revelar la solución.',
    hookPattern: 'Inicia con un momento de alta tensión emocional en consultorio o sala de espera que despierta curiosidad inmediata.',
    visualDirection:
      'Cinematic realistic clinic or hospital consultation room, empathetic specialist and concerned patient in soft clinical daylight, shallow depth of field, authentic documentary drama framing without text overlays.',
    motionDirection:
      'Smooth fluid 24fps slow dramatic push-in, subtle realistic facial micro-expressions and measured hand gestures, steady clinical lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: High-stakes clinical hook statement that stops viewers experiencing the symptom.',
      '3-12s: Emotional backstory explaining the hidden root cause most people ignore.',
      '12-24s: Turning point introducing the simple daily solution and mechanism.',
      '24-35s: Reassuring transformation and clear direct-response CTA.',
    ]),
    bestFor: Object.freeze(['storytelling', 'salud', 'bienestar', 'vsl', 'direct-response']),
  }),

  Object.freeze({
    id: 'whiteboard_2d_explainer',
    name: 'Explicador 2D Dibujado a Mano (Whiteboard)',
    category: 'educational',
    hasProduct: false,
    recommendedEditingStyle: 'editorial_minimal',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Ilustraciones limpias estilo marcador sobre pizarrón blanco que simplifican un mecanismo complejo en segundos.',
    hookPattern: 'Comienza con un diagrama simple dibujado a mano que expone un error común en el primer segundo.',
    visualDirection:
      'Clean minimalist 2D hand-drawn black-and-accent marker sketch illustration on a bright matte whiteboard background, expressive stick-figure or editorial line-art visual metaphors, clean negative space, zero garbled text.',
    motionDirection:
      'Smooth fluid 24fps gentle overhead framing over crisp whiteboard illustration, subtle progressive visual reveal, steady bright exposure, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Simple visual diagram hook contrasting the myth vs reality.',
      '3-14s: Step-by-step visual breakdown of why old methods stall.',
      '14-24s: Clean sketch illustrating how the new mechanism works effortlessly.',
      '24-32s: Summary takeaway and direct call to action.',
    ]),
    bestFor: Object.freeze(['educativo', 'saas', 'finanzas', 'salud', 'infoproductos']),
  }),

  Object.freeze({
    id: 'dark_authority_monologue',
    name: 'Monólogo Autoridad Senior (Claroscuro Cine)',
    category: 'authority',
    hasProduct: false,
    recommendedEditingStyle: 'cinematic_story',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Retrato cinematográfico en claroscuro donde un referente senior habla directo a cámara con máxima credibilidad.',
    hookPattern: 'Toma cerrada a cámara con iluminación dramática y una verdad incómoda entregada con calma absoluta.',
    visualDirection:
      'High-contrast chiaroscuro 35mm cinema portrait of a seasoned, trustworthy senior expert looking directly into the lens in a dark wood-toned study, soft Rembrandt key light, rich shadows, natural skin texture.',
    motionDirection:
      'Smooth fluid 24fps ultra-steady slow camera push-in, calm authoritative facial delivery with minimal head rotation, steady dramatic studio lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-4s: Calm contrarian hook challenging conventional industry wisdom.',
      '4-15s: Authoritative explanation backed by years of experience or clear logic.',
      '15-26s: Present the brand approach as the disciplined, proven standard.',
      '26-35s: Confident, low-hype closing CTA.',
    ]),
    bestFor: Object.freeze(['autoridad', 'b2b', 'premium', 'consultoria', 'salud']),
  }),

  Object.freeze({
    id: 'podcast_studio_clip',
    name: 'Clip de Podcast con Micrófono Boom',
    category: 'authority',
    hasProduct: false,
    recommendedEditingStyle: 'clinical_authority',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Formato nativo de entrevista en estudio de podcast con micrófono boom que genera confianza orgánica inmediata.',
    hookPattern: 'Parece un clip viral extraído de una conversación real donde un experto revela un dato poco conocido.',
    visualDirection:
      'Authentic podcast studio medium close-up, articulate guest speaking slightly off-axis into a matte black broadcast boom microphone, warm acoustic panels and subtle practical studio bokeh in the background.',
    motionDirection:
      'Smooth fluid 24fps locked studio camera with subtle breathing room, natural conversational hand gestures and eye engagement, steady studio lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Mid-conversation hook dropping an unexpected insight or myth-buster.',
      '3-14s: Conversational breakdown explaining the real cause and evidence.',
      '14-24s: Organic mention of what actually worked and why it stands out.',
      '24-32s: Practical recommendation and subtle CTA.',
    ]),
    bestFor: Object.freeze(['podcast', 'autoridad', 'suplementos', 'servicios', 'nativo']),
  }),

  Object.freeze({
    id: 'low_angle_temptation_pov',
    name: 'Hook POV Ángulo Ultra-Bajo (Tentación / Dolor)',
    category: 'story_drama',
    hasProduct: false,
    recommendedEditingStyle: 'cinematic_story',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Encuadre inmersivo desde ángulo ultra-bajo (refrigerador, escritorio, piso) que captura el momento exacto del dolor o antojo.',
    hookPattern: 'Cámara colocada dentro del objeto o superficie mirando hacia arriba al rostro del protagonista en pleno dilema.',
    visualDirection:
      'Dramatic ultra-low-angle POV camera looking upward from inside a glowing fridge, open drawer, or tabletop toward a relatable person hesitating in natural candid lighting, wide-angle cinematic lens immersion.',
    motionDirection:
      'Smooth fluid 24fps immersive static-to-subtle-tilt POV shot, expressive relatable reaction looking down into frame, steady practical lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Ultra-low-angle POV capturing the relatable everyday temptation or pain trigger.',
      '3-12s: Relatable inner monologue describing the recurring frustration.',
      '12-22s: Shift to brighter everyday relief after adopting the product/habit.',
      '22-30s: Emotional payoff and clear CTA.',
    ]),
    bestFor: Object.freeze(['hook-visual', 'nutricion', 'habitos', 'hogar', 'storytelling']),
  }),

  Object.freeze({
    id: 'biocgi_internal_mechanism',
    name: 'Bio-CGI 3D Mecanismo Interno / Macro Científico',
    category: 'educational',
    hasProduct: false,
    recommendedEditingStyle: 'clinical_authority',
    recommendedVoice: 'latam_explicadora_pro',
    recommendedStyleModule: 'skeleton_3d',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Visualización científica 3D en macro que hace visible lo invisible: cómo actúa tu solución por dentro.',
    hookPattern: 'Zoom macro 3D hiper-limpio mostrando el bloqueo, desgaste o proceso interno en los primeros 2 segundos.',
    visualDirection:
      'High-end 3D scientific macro CGI visualization showing internal microscopic mechanism, clean luminous particles clearing a bottleneck or restoring balance, sleek dark-navy clinical backdrop, zero text overlays.',
    motionDirection:
      'Smooth fluid 24fps seamless macro camera glide forward through luminous 3D microscopic structures, steady clinical illumination, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Macro 3D visual of the invisible problem happening beneath the surface.',
      '3-12s: Clear explanation of why surface-level fixes fail to reach the root.',
      '12-22s: Luminous 3D mechanism reveal showing the active ingredient/technology at work.',
      '22-30s: Tangible real-world outcome and CTA.',
    ]),
    bestFor: Object.freeze(['mecanismo', 'suplementos', 'skincare', 'tecnologia', 'limpieza']),
  }),

  Object.freeze({
    id: 'slice_of_life_skit',
    name: 'Conversación Espontánea 2 Personas (Barbería / Café)',
    category: 'ugc_native',
    hasProduct: false,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Diálogo casual entre dos personas en un entorno real (café, barbería, cocina) con cero sensación de comercial.',
    hookPattern: 'Una pregunta espontánea entre amigos/colegas en un lugar cotidiano que dispara curiosidad inmediata.',
    visualDirection:
      'Candid smartphone UGC medium two-shot of two relatable LATAM adults chatting naturally in a sunlit neighborhood cafe or barbershop, authentic casual wardrobe, natural ambient daylight, realistic skin texture.',
    motionDirection:
      'Smooth fluid 24fps natural handheld smartphone feel, expressive conversational reactions and nods between two speakers, steady natural light, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Casual overheard question ("¿Qué te hiciste / qué estás usando?") in a real setting.',
      '3-12s: Skeptical friend pushes back with the top buyer objection.',
      '12-22s: Honest peer-to-peer explanation of the real experience and result.',
      '22-30s: Friendly recommendation CTA.',
    ]),
    bestFor: Object.freeze(['ugc', 'nativo', 'objeciones', 'boca-a-boca', 'tiktok']),
  }),

  Object.freeze({
    id: 'kitchen_science_demo',
    name: 'Experimento Casero Viral (Metáfora Visual)',
    category: 'product_demo',
    hasProduct: false,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_juvenil_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Demostración visual en barra de cocina usando vasos, agua u objetos simples para probar el beneficio sin palabras.',
    hookPattern: 'Experimento visual instantáneo en 2 vasos transparentes sobre la mesa de cocina que retiene hasta ver el resultado.',
    visualDirection:
      'Authentic smartphone tabletop shot on a bright real kitchen counter showing a simple side-by-side visual metaphor experiment with clear glass beakers, water, or everyday household props in natural window daylight.',
    motionDirection:
      'Smooth fluid 24fps steady tabletop smartphone framing, clear pouring or side-by-side reaction movement, steady daylight exposure, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Visual curiosity hook setting up the simple two-glass/tabletop test.',
      '3-12s: Show what happens on the "ordinary" side vs the improved side.',
      '12-22s: Connect the visual metaphor directly to the customer daily outcome.',
      '22-30s: Simple try-it-yourself CTA.',
    ]),
    bestFor: Object.freeze(['demo-visual', 'hogar', 'limpieza', 'skincare', 'suplementos']),
  }),

  Object.freeze({
    id: 'kitchen_ingredient_educator',
    name: 'Educador en Mesa: Ingrediente Real vs Producto',
    category: 'educational',
    hasProduct: true,
    recommendedEditingStyle: 'direct_response_dr',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Presentador educativo en mesa comparando ingredientes o materiales reales junto al empaque exacto del producto.',
    hookPattern: 'Muestra el ingrediente real o componente clave en mesa y revela por qué la mayoría compra versiones diluidas.',
    visualDirection:
      'Bright natural-light kitchen table medium shot of a warm, knowledgeable presenter seated behind fresh raw ingredients or material components arranged neatly beside the exact client product packaging with crisp readable label.',
    motionDirection:
      'Smooth fluid 24fps steady tripod smartphone shot, clear explanatory hand gestures pointing between raw ingredients and the product bottle/box, steady daylight, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Educational hook calling out what to inspect before buying in this category.',
      '3-12s: Compare raw quality ingredients/components vs cheap market shortcuts.',
      '12-22s: Showcase the client product hero with readable packaging and dosage/spec proof.',
      '22-30s: Value summary + guarantee CTA.',
    ]),
    bestFor: Object.freeze(['educativo', 'ingredientes', 'suplementos', 'alimentos', 'skincare']),
  }),

  Object.freeze({
    id: 'pixar_mascot_battle',
    name: 'Mascota 3D Pixar Superhéroe vs Problema',
    category: 'pattern_interrupt',
    hasProduct: false,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'pixar_3d',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Personaje 3D estilo Pixar personificando el beneficio en una batalla divertida contra el villano del problema.',
    hookPattern: 'Abre con un personaje 3D adorable y ultra expresivo enfrentando cara a cara al problema cotidiano.',
    visualDirection:
      'Stylized 3D Pixar-quality cinema animation featuring an expressive heroic little mascot character confronting a comical personified everyday problem villain in a vibrant miniature world, warm volumetric lighting, rich textures.',
    motionDirection:
      'Smooth fluid 24fps Pixar 3D cinema animation, lively expressive facial acting and dynamic heroic sweep, steady warm lighting, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Eye-catching 3D Pixar mascot hook confronting the relatable villain.',
      '3-12s: Comedic escalation showing how the villain ruins the day.',
      '12-22s: Hero mascot activates the product superpower to restore order.',
      '22-30s: Memorable victory pose and energetic CTA.',
    ]),
    bestFor: Object.freeze(['pixar-3d', 'viral', 'storytelling', 'familia', 'pattern-interrupt']),
  }),

  Object.freeze({
    id: 'golden_hour_editorial_hero',
    name: 'Retrato Editorial Golden-Hour Abriendo Producto',
    category: 'ugc_native',
    hasProduct: true,
    recommendedEditingStyle: 'editorial_minimal',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Estética aspiracional de luz dorada abriendo y usando el producto con elegancia natural y alta percepción de valor.',
    hookPattern: 'Retrato luminoso en golden hour que frena el scroll por belleza aspiracional y presenta el producto desde el primer segundo.',
    visualDirection:
      'Aspirational editorial portrait bathed in warm golden-hour window sunlight, stylish relatable creator gently opening and holding the real client product with 100% verbatim label fidelity, soft creamy bokeh, authentic skin glow.',
    motionDirection:
      'Smooth fluid 24fps gentle cinematic handheld glide, graceful product reveal and warm genuine smile toward camera, steady golden-hour exposure, zero flicker.',
    sceneStructure: Object.freeze([
      '0-3s: Golden-hour visual hook unboxing or revealing the hero product.',
      '3-12s: Sensory close-up showing texture, ritual, and effortless daily use.',
      '12-22s: Aspirational lifestyle payoff and subtle social proof.',
      '22-30s: Clean, elevated brand CTA.',
    ]),
    bestFor: Object.freeze(['editorial', 'lujo', 'skincare', 'moda', 'perfumeria', 'lifestyle']),
  }),
]);

const AD_FORMAT_BY_ID = new Map(AD_FORMATS.map((fmt) => [fmt.id, fmt]));

export const AD_FORMAT_IDS = Object.freeze(AD_FORMATS.map((fmt) => fmt.id));

export const AD_FORMAT_CATEGORIES = Object.freeze([
  ...new Set(AD_FORMATS.map((fmt) => fmt.category)),
]);

function normalizeFilterString(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

/**
 * Look up a single proven ad format by its canonical ID.
 * Returns the frozen format object or `null` if not found.
 */
export function getAdFormatById(id) {
  const key = String(id || '').trim();
  if (!key) return null;
  return AD_FORMAT_BY_ID.get(key) || null;
}

/**
 * List proven Meta ad formats filtered by optional `category` and/or `hasProduct`.
 */
export function listAdFormats({ category, hasProduct } = {}) {
  const cat = normalizeFilterString(category);
  const useCategory = Boolean(cat && cat !== 'all');

  let productFilter = null;
  if (typeof hasProduct === 'boolean') {
    productFilter = hasProduct;
  } else if (typeof hasProduct === 'string') {
    const clean = hasProduct.trim().toLowerCase();
    if (clean === 'true') productFilter = true;
    else if (clean === 'false') productFilter = false;
  }

  return AD_FORMATS.filter((fmt) => {
    if (useCategory && fmt.category !== cat) return false;
    if (productFilter !== null && fmt.hasProduct !== productFilter) return false;
    return true;
  });
}
