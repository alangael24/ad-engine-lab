/**
 * CreativeRush Proven Style Modules + Reference-Faithful Continuity Engine.
 *
 * Encodes all empirically verified production rules from GPU benchmarks:
 *  - Reference videos are ALWAYS respected faithfully by default (preserving beat cut/continue cadence and look).
 *  - Optional style override lets users keep a winning reference's exact beat cadence while transferring its look
 *    into one of the 6 proven high-converting CreativeRush modules.
 *  - Smooth 24fps motion sanitizer strips stop-motion/flicker artifacts in Claymation & LEGO.
 *  - Continuous-take chaining (10-15s) enforces frontal/3/4 face lock (±30°) and steady camera distance.
 */

export const MAX_AD_DURATION_SECONDS = 300; // Up to 5-minute VSLs / long-form ads
export const MAX_AD_SCENES = 75;
export const MAX_AD_WORDS = 1500;
export const MAX_CONTINUOUS_HOPS = 4; // Up to ~15s unbroken take (4 × ~3.2-3.8s hops)

export const STYLE_MODULES = Object.freeze({
  reference_faithful: Object.freeze({
    id: 'reference_faithful',
    name: 'Fiel a tu video de referencia',
    tagline: 'Conserva exactamente el estilo visual, encuadre y cortes del anuncio ganador que subiste.',
    idealFor: 'Clonar la estructura y ritmo de un anuncio probado de Meta o TikTok',
    defaultVoiceId: 'latam_vendedor_dr_mx',
    requiresReference: true,
    imageStyleRule:
      'Match the exact visual medium, lighting, lens framing, and color palette of the uploaded reference video while faithfully integrating the client product silhouette and printed label.',
    motionSafetyRule:
      'Smooth fluid 24fps cinematic motion faithful to the reference camera energy, steady lighting, zero flicker, no text overlays.',
    continuityRule:
      'For continuous chained shots, maintain frontal or three-quarter face orientation (±30°) and steady camera distance to prevent identity drift.',
    bannedMotionTokens: [],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'follow_reference',
  }),

  ugc_realista: Object.freeze({
    id: 'ugc_realista',
    name: 'UGC Realista',
    tagline: 'Cámara en mano estilo celular con presentador natural, luz real y hooks directos.',
    idealFor: 'Ecommerce general, suplementos, skincare, testimonios y respuesta directa en TikTok/Reels',
    defaultVoiceId: 'latam_ugc_chica_mx',
    requiresReference: false,
    imageStyleRule:
      'Authentic smartphone UGC photograph in natural daylight or real home/outdoor environment, realistic skin pores, natural candid posture, zero studio polish, faithful real product label when held.',
    motionSafetyRule:
      'Smooth fluid 24fps handheld smartphone UGC video, natural facial expressions and hand gestures, steady daylight exposure, realistic skin pores, zero flicker, no text.',
    continuityRule:
      'Keep speaker face directed toward camera lens (±25° max turn) and maintain steady camera distance across chained hops for 100% facial identity lock.',
    bannedMotionTokens: ['flicker', 'strobe', 'glitch'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'hook_continue_then_cuts',
  }),

  pixar_3d: Object.freeze({
    id: 'pixar_3d',
    name: 'Pixar 3D Drama',
    tagline: 'Animación cinematográfica 3D con personajes ultra expresivos y storytelling emocional.',
    idealFor: 'Hooks emocionales, historias de transformación, bienestar y productos familiares',
    defaultVoiceId: 'latam_narrador_pixar',
    requiresReference: false,
    imageStyleRule:
      'Stylized 3D Pixar-style cinema animation, rich warm soft lighting, expressive big eyes and nuanced emotion, clean readable silhouette, preserve exact product colors and readable label.',
    motionSafetyRule:
      'Smooth fluid 24fps Pixar 3D cinema animation, expressive facial micro-acting, gentle camera push-in, steady soft lighting, zero flicker, no text.',
    continuityRule:
      'Keep lighting palette, wardrobe details, and camera distance stable across chained emotional beats.',
    bannedMotionTokens: ['stop-motion', 'flicker', 'jitter'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'emotional_continue_blocks',
  }),

  claymation: Object.freeze({
    id: 'claymation',
    name: 'Claymation Artesanal',
    tagline: 'Miniatura física hecha a mano en plastilina real que frena el scroll al instante.',
    idealFor: 'Hooks disruptivos, problemas cotidianos exagerados y anuncios virales compartibles',
    defaultVoiceId: 'latam_vendedor_dr_mx',
    requiresReference: false,
    imageStyleRule:
      'Detailed cinematic claymation scene — hand-sculpted plasticine characters with matte clay skin carrying thumb-worked smoothing and fine tool striations, chunky rounded clay hands with no realistic fingernails, real woven fabric clothing, physical miniature set photographed with macro shallow depth of field and warm practical light; miniature world continuing beyond every frame edge; preserve exact product silhouette and printed paper label.',
    motionSafetyRule:
      'Smooth fluid 24fps 3D claymation motion, steady miniature-set lighting, zero flicker, no text.',
    continuityRule:
      'Preserve clay set props, lighting, and character sculpt identically across chained hops.',
    bannedMotionTokens: ['stop-motion', 'stop motion', 'choppy', 'flicker', 'flickers', 'flickering', 'strobe'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'dynamic_cuts',
  }),

  skeleton_3d: Object.freeze({
    id: 'skeleton_3d',
    name: 'Skeleton Viral (Día 1 → Día 365)',
    tagline: 'Formato viral con esqueleto 3D expresivo en progresión escalada (Día 1 → Día 30 → Día 365).',
    idealFor: 'Transformaciones, suplementos, SaaS, B2B, hábitos, costo de inacción y hooks virales',
    defaultVoiceId: 'latam_especialista_mx',
    requiresReference: false,
    imageStyleRule:
      'A full anatomical skeleton with natural adult human proportions, tall and lanky, smooth ivory-cream bones with realistic bone detail (NOT toy-smooth, NOT chibi, NOT scary), and large expressive cartoon eyes with white sclera and dark pupils set in the eye sockets. Cinematic 3D animated render in a photoreal environment, warm atmospheric lighting, 9:16 vertical; preserve exact real product packaging in reveal shots.',
    motionSafetyRule:
      'Smooth fluid 24fps cinematic 3D animation, one clear skeleton action and one simple camera move, steady atmospheric lighting, zero flicker, no lipsync, no text.',
    continuityRule:
      'Keep the exact same Bare-Bones Cinematic skeleton proportions, eyes, and world lighting across every scene.',
    bannedMotionTokens: ['stop-motion', 'flicker', 'strobe'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'mechanism_continue_blocks',
  }),

  zack_d_3d: Object.freeze({
    id: 'zack_d_3d',
    name: 'Zack D. Explainer 3D',
    tagline: '3D semi-realista estilo Blender con cortes anatómicos macro, analogías en fondo azul cielo y narración factual.',
    idealFor: 'Salud, suplementos, ciencia de producto, curiosidades y demos con autoridad',
    defaultVoiceId: 'latam_especialista_mx',
    requiresReference: false,
    imageStyleRule:
      'Semi-realistic Blender/Unreal 3D explainer render with realistic human proportions (NOT chibi/Pixar-cute), tactile skin subsurface scattering, close wide-angle lens, alternating bright high-key radial sky-blue-to-white analogy shots, glossy anatomical macro cross-section cutaways, and contextual 3D scenes; photo-accurate product reveal; zero platform edge.',
    motionSafetyRule:
      'Smooth continuous 24fps 3D explainer camera move, one concrete physical/internal mechanism action per shot, steady lighting, zero flicker, no captions.',
    continuityRule:
      'Keep the same semi-realistic 3D Blender rendering look and lighting continuity across exterior, analogy, and anatomical cutaway shots.',
    bannedMotionTokens: ['stop-motion', 'flicker', 'strobe'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'mechanism_continue_blocks',
  }),

  crochet_3d: Object.freeze({
    id: 'crochet_3d',
    name: 'Crochet Diorama 3D',
    tagline: 'Mundo miniatura 100% tejido a mano en estambre y crochet con textura hiper-táctil.',
    idealFor: 'Perfumes, bienestar, skincare, hogar, regalos y marcas que buscan estética única',
    defaultVoiceId: 'latam_narrador_pixar',
    requiresReference: false,
    imageStyleRule:
      'Stop-motion animation diorama scene, handmade knitted and crocheted miniature world. Every surface, character, object, and background is made of visible yarn stitches and fabric loops. Simple body poses, floating yarn ball orbs for atmospheric effects, single motivated natural window light. No smooth surfaces, no photorealistic skin, no studio lighting.',
    motionSafetyRule:
      'Gentle deliberate motion, minimal locked or slow-push camera. Ensure the entire scene remains fully crocheted and knitted throughout every frame with visible yarn stitch texture and zero smooth CGI surfaces, zero flicker, no text.',
    continuityRule:
      'Keep the same handmade yarn diorama palette, character proportions, and single motivated light direction across every scene.',
    bannedMotionTokens: ['flicker', 'strobe'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'dynamic_cuts',
  }),

  lego_3d: Object.freeze({
    id: 'lego_3d',
    name: 'LEGO 3D',
    tagline: 'Escenas en bloques 3D con humor cotidiano y ritmo ágil de altísima retención.',
    idealFor: 'Anuncios humorísticos, hogar, pareja, fitness y productos con objeciones claras',
    defaultVoiceId: 'latam_ugc_chico_co',
    requiresReference: false,
    imageStyleRule:
      'Crisp 3D CGI LEGO minifigure and studded brick environment in warm steady daylight, glossy ABS plastic reflections, expressive minifigure face; preserve exact real product packaging clearly.',
    motionSafetyRule:
      'Smooth fluid 24fps 3D CGI LEGO animation, steady warm lighting, zero stop-motion jitter, zero flicker, no text.',
    continuityRule:
      'Lock every background brick stud and prop position identically across chained hops.',
    bannedMotionTokens: ['stop-motion', 'stop motion', 'choppy', 'flicker', 'flickers', 'flickering', 'strobe'],
    recommendedResolution: { product: '720p', story: '480p_upscale' },
    defaultTransitionMix: 'dynamic_cuts',
  }),

  producto_pro: Object.freeze({
    id: 'producto_pro',
    name: 'Demo Producto Pro',
    tagline: 'Planos macro cinematográficos enfocados en textura, uso real y empaque impecable.',
    idealFor: 'Cosméticos, gadgets, perfumería, moda y marcas premium',
    defaultVoiceId: 'latam_vendedor_dr_mx',
    requiresReference: false,
    imageStyleRule:
      'High-end commercial macro product photography, crisp softbox highlights, clean tactile surfaces, 100% verbatim packaging typography and silhouette.',
    motionSafetyRule:
      'Smooth fluid 24fps commercial tabletop camera glide, steady studio exposure, crystal-clear product label, zero flicker, no text.',
    continuityRule:
      'Use clean deliberate cuts between macro angles; only chain slow continuous hero orbits.',
    bannedMotionTokens: ['stop-motion', 'flicker', 'jitter', 'shaky'],
    recommendedResolution: { product: '720p', story: '720p' },
    defaultTransitionMix: 'dynamic_cuts',
  }),
});

export function getStyleModule(moduleId) {
  if (!moduleId || moduleId === 'auto') return null;
  if (!Object.hasOwn(STYLE_MODULES, moduleId)) {
    throw Object.assign(new Error('STYLE_MODULE_INVALID'), { code: 'STYLE_MODULE_INVALID' });
  }
  return STYLE_MODULES[moduleId];
}

export function listPublicStyleModules() {
  return Object.values(STYLE_MODULES)
    .filter((m) => !m.requiresReference)
    .map(({ id, name, tagline, idealFor, defaultVoiceId }) => ({
      id,
      name,
      tagline,
      idealFor,
      defaultVoiceId,
    }));
}

/**
 * Resolves the effective creative plan combining:
 *  - Reference video fidelity (default when a reference exists)
 *  - Optional proven style module (either standalone OR applied on top of a reference's beat cadence)
 */
export function resolveStyleDirection({ moduleId = null, editingStyleId = null, referenceAnalysis = null } = {}) {
  const explicitModule = getStyleModule(moduleId);
  const hasReference = Boolean(referenceAnalysis && Array.isArray(referenceAnalysis.beats) && referenceAnalysis.beats.length);
  const editingStyle = resolveEditingStyle({ styleId: editingStyleId, referenceAnalysis });

  if (hasReference && (!explicitModule || explicitModule.id === 'reference_faithful')) {
    return {
      mode: 'reference_faithful',
      module: STYLE_MODULES.reference_faithful,
      preserveReferenceCadence: true,
      preserveReferenceVisualStyle: true,
      editingStyle,
      beats: referenceAnalysis.beats.map((b, idx) => ({
        id: b.id || `B${idx + 1}`,
        transition: idx === 0 ? 'cut' : b.transition === 'continue' ? 'continue' : 'cut',
        observedFrom: b.observedFrom,
        observedTo: b.observedTo,
      })),
    };
  }

  const chosen = explicitModule || STYLE_MODULES.ugc_realista;
  return {
    mode: hasReference ? 'reference_cadence_with_module' : 'module_standalone',
    module: chosen,
    preserveReferenceCadence: hasReference,
    preserveReferenceVisualStyle: false,
    editingStyle,
    beats: hasReference
      ? referenceAnalysis.beats.map((b, idx) => ({
          id: b.id || `B${idx + 1}`,
          transition: idx === 0 ? 'cut' : b.transition === 'continue' ? 'continue' : 'cut',
          observedFrom: b.observedFrom,
          observedTo: b.observedTo,
        }))
      : [],
  };
}

/**
 * Sanitizes an H3 motion prompt against known jitter/flicker failure modes
 * and appends continuous-take safety constraints when chaining from the prior clip's last frame.
 */
export function sanitizeH3MotionPrompt(prompt, { moduleId = null, transition = 'cut' } = {}) {
  let clean = String(prompt || '').trim();
  const mod = getStyleModule(moduleId) || STYLE_MODULES.reference_faithful;

  for (const token of mod.bannedMotionTokens) {
    const re = new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    clean = clean.replace(re, 'smooth fluid 24fps');
  }

  clean = clean.replace(/\{IMG_[A-Z0-9_]+\}/g, '').replace(/\s{2,}/g, ' ').trim();

  if (transition === 'continue' && !/continuing seamlessly|same.*shot/i.test(clean)) {
    const lockNote =
      mod.id === 'ugc_realista'
        ? ' Keep face directed toward the camera without turning away and keep camera distance steady.'
        : ' Maintain exact lighting, subject identity, and steady camera distance seamlessly from the opening frame.';
    clean = `${clean}${lockNote}`.trim();
  }

  if (!/zero flicker/i.test(clean)) {
    clean = `${clean.replace(/\.$/, '')}. Single smooth steady 24fps motion, steady lighting, zero flicker, zero vertical bobbing or vibration.`;
  }

  return clean;
}

// ---------------------------------------------------------------------------
// Reference-Matched Editing Styles (8 authentic real-world ad editing presets)
// ---------------------------------------------------------------------------

export const EDITING_SUBTITLE_POSITIONS = Object.freeze(['top', 'middle', 'bottom']);
export const EDITING_SUBTITLE_ANIMATIONS = Object.freeze(['pop', 'karaoke', 'fade', 'none']);
export const EDITING_CUT_RHYTHMS = Object.freeze(['fast_hook', 'steady_ugc', 'cinematic_slow', 'hyper_retention']);
export const EDITING_TRANSITIONS = Object.freeze(['hard_cut', 'punch_zoom', 'soft_dissolve']);
export const EDITING_COLOR_LOOKS = Object.freeze([
  'natural_iphone',
  'warm_editorial',
  'high_contrast_punch',
  'clean_clinical',
  'dark_luxury',
  'podcast_8k_look',
  'neutral_crisp_8k',
]);
export const EDITING_MUSIC_ENERGIES = Object.freeze(['none', 'ambient', 'upbeat', 'dramatic']);

export const DEFAULT_EDITING_PRESET_ID = 'tiktok_ugc_clean';

export const EDITING_STYLE_PRESETS = Object.freeze({
  hormozi_bold: Object.freeze({
    id: 'hormozi_bold',
    presetId: 'hormozi_bold',
    name: 'Hormozi / Viral Pop',
    tagline: 'Subtítulos enormes en mayúsculas con palabra activa amarilla, contorno negro y cortes rápidos de alta retención.',
    idealFor: 'Hooks virales, infoproductos, suplementos y anuncios de respuesta directa en Reels/TikTok',
    subtitleStyle: Object.freeze({
      styleId: 'hormozi_bold',
      font: 'Montserrat Black',
      fontSize: 56,
      primaryColor: '#FFFFFF',
      highlightColor: '#FFE600',
      outlineColor: '#000000',
      boxOpacity: 0.0,
      position: 'bottom',
      maxWordsPerChunk: 3,
      uppercase: true,
      animation: 'pop',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 2.2,
      cutRhythm: 'fast_hook',
      transition: 'punch_zoom',
    }),
    colorLook: 'high_contrast_punch',
    musicProfile: Object.freeze({
      energy: 'upbeat',
      duckingDb: -18,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: true,
      bannerStyle: 'bold_gold_bar',
      opensWithFace: true,
      opensWithProduct: false,
    }),
  }),

  tiktok_ugc_clean: Object.freeze({
    id: 'tiktok_ugc_clean',
    presetId: 'tiktok_ugc_clean',
    name: 'TikTok UGC Nativo',
    tagline: 'Subtítulos limpios en caja sutil tipo TikTok en minúsculas naturales y look auténtico de iPhone sin filtros.',
    idealFor: 'Testimonios UGC orgánicos, reseñas cotidianas y anuncios nativos que no parecen comercial',
    subtitleStyle: Object.freeze({
      styleId: 'tiktok_ugc_clean',
      font: 'Montserrat ExtraBold',
      fontSize: 44,
      primaryColor: '#FFFFFF',
      highlightColor: '#FFE600',
      outlineColor: '#0B0D12',
      boxOpacity: 0.72,
      position: 'bottom',
      maxWordsPerChunk: 4,
      uppercase: false,
      animation: 'pop',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 3.0,
      cutRhythm: 'steady_ugc',
      transition: 'hard_cut',
    }),
    colorLook: 'natural_iphone',
    musicProfile: Object.freeze({
      energy: 'ambient',
      duckingDb: -20,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: false,
      bannerStyle: 'none',
      opensWithFace: true,
      opensWithProduct: false,
    }),
  }),

  editorial_minimal: Object.freeze({
    id: 'editorial_minimal',
    presetId: 'editorial_minimal',
    name: 'Editorial Minimal / Lujo',
    tagline: 'Tipografía serifa elegante color crema en tercio inferior, sombra suave, color cálido editorial y disolvencias sutiles.',
    idealFor: 'Skincare, perfumería, moda premium, joyería y marcas de estética minimalista',
    subtitleStyle: Object.freeze({
      styleId: 'editorial_minimal',
      font: 'DejaVu Serif',
      fontSize: 32,
      primaryColor: '#F8F4EC',
      highlightColor: '#E6D3B3',
      outlineColor: '#2A2420',
      boxOpacity: 0.0,
      position: 'bottom',
      maxWordsPerChunk: 6,
      uppercase: false,
      animation: 'fade',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 4.0,
      cutRhythm: 'cinematic_slow',
      transition: 'soft_dissolve',
    }),
    colorLook: 'warm_editorial',
    musicProfile: Object.freeze({
      energy: 'ambient',
      duckingDb: -18,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: false,
      bannerStyle: 'none',
      opensWithFace: false,
      opensWithProduct: true,
    }),
  }),

  clinical_authority: Object.freeze({
    id: 'clinical_authority',
    presetId: 'clinical_authority',
    name: 'Autoridad Clínica / Experto',
    tagline: 'Subtítulos nítidos blanco y cian de alto contraste, look clínico limpio y encuadre estable de experto o podcast.',
    idealFor: 'Doctores, nutriólogos, salud, suplementos clínicos y formato entrevista o podcast',
    subtitleStyle: Object.freeze({
      styleId: 'clinical_authority',
      font: 'DejaVu Sans',
      fontSize: 38,
      primaryColor: '#FFFFFF',
      highlightColor: '#00E5FF',
      outlineColor: '#0A1929',
      boxOpacity: 0.72,
      position: 'bottom',
      maxWordsPerChunk: 5,
      uppercase: false,
      animation: 'karaoke',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 3.5,
      cutRhythm: 'steady_ugc',
      transition: 'hard_cut',
    }),
    colorLook: 'clean_clinical',
    musicProfile: Object.freeze({
      energy: 'none',
      duckingDb: -24,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: true,
      bannerStyle: 'clinical_bar',
      opensWithFace: true,
      opensWithProduct: false,
    }),
  }),

  direct_response_dr: Object.freeze({
    id: 'direct_response_dr',
    presetId: 'direct_response_dr',
    name: 'Respuesta Directa / VSL',
    tagline: 'Barra superior de titular gancho + subtítulos blanco y dorado en karaoke con cortes de retención de 2 a 3 segundos.',
    idealFor: 'Suplementos, VSLs de alta conversión, ofertas con garantía y tráfico frío en Meta Ads',
    subtitleStyle: Object.freeze({
      styleId: 'direct_response_dr',
      font: 'DejaVu Sans',
      fontSize: 44,
      primaryColor: '#FFFFFF',
      highlightColor: '#FFD700',
      outlineColor: '#000000',
      boxOpacity: 0.0,
      position: 'bottom',
      maxWordsPerChunk: 4,
      uppercase: true,
      animation: 'karaoke',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 2.5,
      cutRhythm: 'fast_hook',
      transition: 'hard_cut',
    }),
    colorLook: 'high_contrast_punch',
    musicProfile: Object.freeze({
      energy: 'dramatic',
      duckingDb: -16,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: true,
      bannerStyle: 'bold_gold_bar',
      opensWithFace: true,
      opensWithProduct: false,
    }),
  }),

  split_comparison: Object.freeze({
    id: 'split_comparison',
    presetId: 'split_comparison',
    name: 'Antes / Después y Comparativa',
    tagline: 'Insignias superiores claras para contraste problema-solución con subtítulos inferiores limpios y ritmo estructurado.',
    idealFor: 'Demostraciones antes/después, limpieza, belleza, hogar y comparativas contra competencia',
    subtitleStyle: Object.freeze({
      styleId: 'split_comparison',
      font: 'DejaVu Sans',
      fontSize: 40,
      primaryColor: '#FFFFFF',
      highlightColor: '#38EF7D',
      outlineColor: '#0F172A',
      boxOpacity: 0.78,
      position: 'bottom',
      maxWordsPerChunk: 4,
      uppercase: true,
      animation: 'pop',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 2.8,
      cutRhythm: 'fast_hook',
      transition: 'hard_cut',
    }),
    colorLook: 'clean_clinical',
    musicProfile: Object.freeze({
      energy: 'upbeat',
      duckingDb: -18,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: true,
      bannerStyle: 'comparison_badge',
      opensWithFace: false,
      opensWithProduct: true,
    }),
  }),

  cinematic_story: Object.freeze({
    id: 'cinematic_story',
    presetId: 'cinematic_story',
    name: 'Historia Cinematográfica 35mm',
    tagline: 'Subtítulos fílmicos discretos en parte baja, gradación cálida profunda y planos pausados de 3.8 a 5 segundos.',
    idealFor: 'Storytelling emocional, mini-documentales de marca, historias de fundadores y bienestar',
    subtitleStyle: Object.freeze({
      styleId: 'cinematic_story',
      font: 'DejaVu Serif',
      fontSize: 30,
      primaryColor: '#F4EFE6',
      highlightColor: '#E8C57A',
      outlineColor: '#14110F',
      boxOpacity: 0.0,
      position: 'bottom',
      maxWordsPerChunk: 6,
      uppercase: false,
      animation: 'fade',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 4.4,
      cutRhythm: 'cinematic_slow',
      transition: 'soft_dissolve',
    }),
    colorLook: 'dark_luxury',
    musicProfile: Object.freeze({
      energy: 'dramatic',
      duckingDb: -15,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: false,
      bannerStyle: 'none',
      opensWithFace: true,
      opensWithProduct: false,
    }),
  }),

  dynamic_product_promo: Object.freeze({
    id: 'dynamic_product_promo',
    presetId: 'dynamic_product_promo',
    name: 'Promo Producto E-com Rápida',
    tagline: 'Ráfagas cinéticas en mayúsculas, punch-in zooms energéticos, color de estudio nítido y cortes ultrarrápidos de 1.8 a 2.5s.',
    idealFor: 'Gadgets, lanzamientos de producto, ofertas relámpago y catálogos ecommerce dinámicos',
    subtitleStyle: Object.freeze({
      styleId: 'dynamic_product_promo',
      font: 'DejaVu Sans',
      fontSize: 48,
      primaryColor: '#FFFFFF',
      highlightColor: '#FF4D4D',
      outlineColor: '#000000',
      boxOpacity: 0.0,
      position: 'middle',
      maxWordsPerChunk: 2,
      uppercase: true,
      animation: 'pop',
    }),
    pacing: Object.freeze({
      avgShotSeconds: 2.1,
      cutRhythm: 'hyper_retention',
      transition: 'punch_zoom',
    }),
    colorLook: 'high_contrast_punch',
    musicProfile: Object.freeze({
      energy: 'upbeat',
      duckingDb: -14,
    }),
    hookTreatment: Object.freeze({
      hasTopBanner: true,
      bannerStyle: 'promo_pill',
      opensWithFace: false,
      opensWithProduct: true,
    }),
  }),
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function cleanHex(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

function cleanEnum(val, allowed, fallback) {
  return typeof val === 'string' && allowed.includes(val) ? val : fallback;
}

function cleanFont(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replace(/[,\r\n{}]/g, '').trim().slice(0, 64);
  return cleaned || fallback;
}

function cleanBannerStyle(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replace(/[^a-zA-Z0-9_-]/g, '').trim().slice(0, 40);
  return cleaned || fallback;
}

export function getEditingStylePreset(styleId) {
  if (!styleId || styleId === 'auto' || styleId === 'reference_matched') return null;
  if (!Object.hasOwn(EDITING_STYLE_PRESETS, styleId)) {
    throw Object.assign(new Error('EDITING_STYLE_INVALID'), { code: 'EDITING_STYLE_INVALID' });
  }
  return EDITING_STYLE_PRESETS[styleId];
}

export function listEditingStylePresets() {
  return Object.values(EDITING_STYLE_PRESETS).map(
    ({ id, presetId, name, tagline, idealFor, colorLook, subtitleStyle, pacing, musicProfile, hookTreatment }) => ({
      id,
      presetId,
      name,
      tagline,
      idealFor,
      colorLook,
      subtitleStyle: { ...subtitleStyle },
      pacing: { ...pacing },
      musicProfile: { ...musicProfile },
      hookTreatment: { ...hookTreatment },
    })
  );
}

/**
 * Cleanly merges a canonical editing preset with any custom editingProfile extracted
 * from a user's uploaded reference video (and optional explicit overrides).
 *
 * Accepts either:
 *  - A preset ID string (e.g. 'hormozi_bold')
 *  - An options object `{ styleId, presetId, editingProfile, referenceProfile, referenceAnalysis, overrides }`
 *  - A raw editingProfile object `{ presetId, subtitleStyle, pacing, colorLook, musicProfile, hookTreatment }`
 */
export function resolveEditingStyle(input = {}) {
  const opts = typeof input === 'string' ? { styleId: input } : input && typeof input === 'object' ? input : {};

  const directProfile =
    opts.subtitleStyle || opts.pacing || opts.colorLook || opts.musicProfile || opts.hookTreatment ? opts : null;

  const refProfile =
    opts.editingProfile ||
    opts.referenceProfile ||
    opts.referenceAnalysis?.editingProfile ||
    directProfile ||
    null;

  const explicitStyleId = opts.styleId || opts.editingStyleId || null;
  const candidatePresetId =
    (explicitStyleId && explicitStyleId !== 'auto' && explicitStyleId !== 'reference_matched' && Object.hasOwn(EDITING_STYLE_PRESETS, explicitStyleId)
      ? explicitStyleId
      : null) ||
    (refProfile?.presetId && Object.hasOwn(EDITING_STYLE_PRESETS, refProfile.presetId) ? refProfile.presetId : null) ||
    (opts.presetId && Object.hasOwn(EDITING_STYLE_PRESETS, opts.presetId) ? opts.presetId : null) ||
    DEFAULT_EDITING_PRESET_ID;

  const base = EDITING_STYLE_PRESETS[candidatePresetId];
  const customLayers = [];
  if (refProfile && typeof refProfile === 'object') customLayers.push(refProfile);
  if (opts.overrides && typeof opts.overrides === 'object') customLayers.push(opts.overrides);

  const sub = { ...base.subtitleStyle };
  const pac = { ...base.pacing };
  let colorLook = base.colorLook;
  const music = { ...base.musicProfile };
  const hook = { ...base.hookTreatment };

  for (const layer of customLayers) {
    if (layer.subtitleStyle && typeof layer.subtitleStyle === 'object') {
      const s = layer.subtitleStyle;
      if (typeof s.styleId === 'string' && s.styleId.trim()) {
        sub.styleId = s.styleId.trim().slice(0, 48);
      }
      sub.font = cleanFont(s.font, sub.font);
      sub.fontSize = Math.round(clampNumber(s.fontSize, 20, 84, sub.fontSize));
      sub.primaryColor = cleanHex(s.primaryColor, sub.primaryColor);
      sub.highlightColor = cleanHex(s.highlightColor, sub.highlightColor);
      sub.outlineColor = cleanHex(s.outlineColor, sub.outlineColor);
      sub.boxOpacity = Math.round(clampNumber(s.boxOpacity, 0, 1, sub.boxOpacity) * 100) / 100;
      sub.position = cleanEnum(s.position, EDITING_SUBTITLE_POSITIONS, sub.position);
      sub.maxWordsPerChunk = Math.round(clampNumber(s.maxWordsPerChunk, 1, 8, sub.maxWordsPerChunk));
      if (typeof s.uppercase === 'boolean') sub.uppercase = s.uppercase;
      sub.animation = cleanEnum(s.animation, EDITING_SUBTITLE_ANIMATIONS, sub.animation);
    }

    if (layer.pacing && typeof layer.pacing === 'object') {
      const p = layer.pacing;
      pac.avgShotSeconds = Math.round(clampNumber(p.avgShotSeconds, 1.0, 10.0, pac.avgShotSeconds) * 100) / 100;
      pac.cutRhythm = cleanEnum(p.cutRhythm, EDITING_CUT_RHYTHMS, pac.cutRhythm);
      pac.transition = cleanEnum(p.transition, EDITING_TRANSITIONS, pac.transition);
    }

    if (layer.colorLook != null) {
      colorLook = cleanEnum(layer.colorLook, EDITING_COLOR_LOOKS, colorLook);
    }

    if (layer.musicProfile && typeof layer.musicProfile === 'object') {
      const m = layer.musicProfile;
      music.energy = cleanEnum(m.energy, EDITING_MUSIC_ENERGIES, music.energy);
      music.duckingDb = Math.round(clampNumber(m.duckingDb, -36, -6, music.duckingDb));
    }

    if (layer.hookTreatment && typeof layer.hookTreatment === 'object') {
      const h = layer.hookTreatment;
      if (typeof h.hasTopBanner === 'boolean') hook.hasTopBanner = h.hasTopBanner;
      hook.bannerStyle = cleanBannerStyle(h.bannerStyle, hook.bannerStyle);
      if (typeof h.opensWithFace === 'boolean') hook.opensWithFace = h.opensWithFace;
      if (typeof h.opensWithProduct === 'boolean') hook.opensWithProduct = h.opensWithProduct;
    }
  }

  return {
    presetId: base.id,
    name: base.name,
    subtitleStyle: sub,
    pacing: pac,
    colorLook,
    musicProfile: music,
    hookTreatment: hook,
  };
}
