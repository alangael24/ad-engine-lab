/**
 * CreativeRush AI — Production Concept Playbooks.
 *
 * Distills Alan's 4 battle-tested viral ad-direction playbooks directly into
 * Cloudflare's LLM script/storyboard generator and prompt guards:
 *  - `skeleton_3d`  (Skeleton Viral "Día 1 -> Día 365" progression + locked Character Bible)
 *  - `zack_d_3d`    (Zack D. Films 3D Explainer — infinite blue canvas, 4 shot types, deadpan voice)
 *  - `claymation`   (Handcrafted plasticine miniature world + physicality invariants)
 *  - `crochet_3d`   (Handmade crocheted/knitted diorama world + yarn-orb rules + I2V guard)
 *
 * Pure JS, zero Node built-ins (100% Cloudflare Workers compatible).
 */

export const SKELETON_CHARACTER_BIBLE =
  'Single full-frame 9:16 vertical shot (never split panels, never collage, never filmstrip). A full anatomical skeleton with natural adult human proportions, tall and lanky, smooth ivory-cream bones with realistic bone detail (NOT toy-smooth, NOT chibi, NOT scary), and large expressive cartoon eyes with white sclera and dark pupils set in the eye sockets, giving an emotive, surprised, lovable face. No clothing.';

export const ZACK_D_INFINITE_WORLD_RULE =
  'Single full-frame 9:16 shot (never split-screen or multi-panel collage), semi-realistic Blender/Unreal 3D explainer render with realistic human proportions, tactile skin subsurface scattering, close wide-angle lens, bright high-key lighting, zero platform edge, zero ceiling, zero walls.';

export const CLAYMATION_STYLE_BLOCK =
  'Detailed cinematic claymation scene — hand-sculpted plasticine characters with appealing idealized builds and richly sculpted features, matte clay skin carrying thumb-worked smoothing and fine tool striations, chunky rounded clay hands with softly tapered fingertips and no realistic fingernails, real woven fabric clothing with stitched seams, staged on a physical miniature set photographed with a macro lens at shallow depth of field with warm practical lighting and soft rim light, miniature world continuing beyond every frame edge.';

export const CLAYMATION_PHYSICALITY_TAIL =
  'Everything in frame is hand-sculpted plasticine and permitted real fabric with real cast shadows. No photographic human skin, no real human hands, no realistic fingernails, no smooth CGI render, no visible workbench or set boundary.';

export const CROCHET_UNIVERSAL_POSITIVE =
  'Stop-motion animation diorama scene, handmade knitted and crocheted miniature world. The entire scene is fully crocheted and knitted — every surface, character, object, and skin is made of visible yarn stitches and fabric loops. No realistic skin, no smooth surfaces, no photorealistic textures anywhere in the frame. Every element, including hands, arms, faces, and backgrounds, must have visible knit and crochet stitch texture throughout.';

export const CROCHET_I2V_CLOSING_LINE =
  'Ensure the entire scene remains fully crocheted and knitted throughout every frame — all characters, objects, and surfaces must retain visible yarn stitch texture with no realistic or smooth surfaces at any point. Non-CGI. Non-cinematic. Animations must start at the first frame. Non-disney.';

const NO_TEXT_SUFFIX =
  'strictly zero text overlays, no captions, no words, no letters, no logos, no watermark, no UI';

export const CONCEPT_PLAYBOOKS = Object.freeze({
  skeleton_3d: Object.freeze({
    id: 'skeleton_3d',
    name: 'Skeleton Viral (Día 1 → Día 365)',
    scriptRules: [
      'FORMATO SKELETON AD VIRAL (segunda persona, tiempo presente): abre SIEMPRE con una pregunta de curiosity-gap en español latino natural (ej. "¿Qué pasaría si usaras [producto] todos los días?", "¿Qué pasa si nunca arreglas [problema]?", "¿Cuántos días aguantas así?").',
      'Usa una columna de progresión escalada con marcadores concretos: Día 1 → Día 7 / Día 14 → Día 30 → Día 90 / Día 365 (o Hora 1 → Hora 24 / Nivel 1 → Nivel 5). Cada escena sube la intensidad y cierra con mini-loops de retención ("...pero eso no es nada comparado con el Día 30").',
      'Cada frase debe traducir el beneficio o dolor en una IMAGEN FÍSICA VISCERAL (nunca adjetivos corporativos vacíos como "revolucionario", "solución integral" o "increíble"). Frases cortas, directas y cinematográficas.',
      'El giro ("the turn"): construye primero la tensión o el dolor real y luego introduce el producto en un solo beat limpio como la respuesta al loop ("Entonces pruebas [producto]..."), seguido de la transformación triunfal y un CTA suave ligado a la oferta/garantía.',
      'EL MISMO ESQUELETO protagoniza el anuncio de principio a fin (sin encasillarlo a un único diseño rígido: adapta estilo, accesorios, ropa o aura/órganos al brief del cliente — por defecto usa hueso marfil expresivo estilo Resilia con grandes ojos cartoon y corazón brillante, o cualquier variante que pida el brief como neón rayos-X, deportivo, casual o comedia). Define ese protagonista único en heroCharacterPrompt (retrato 1:1 limpio) y varía encuadres entre escenas.',
      'En motionPrompt describe SOLO 1 acción del esqueleto + 1 movimiento simple de cámara (24fps fluido, sin parpadeo, sin diálogo ni texto en pantalla).',
    ].join('\n'),
    characterBible: SKELETON_CHARACTER_BIBLE,
    defaultHookBanner: '¿QUÉ PASARÍA SI HICIERAS ESTO?',
    bannedImageTokens: [],
  }),

  zack_d_3d: Object.freeze({
    id: 'zack_d_3d',
    name: 'Zack D. Explainer 3D',
    scriptRules: [
      'FORMATO ZACK D. FILMS AUTÉNTICO: narración calmada, factual, directa y curiosa explicando un mecanismo real paso a paso ("Cuando tomas esto...", "Por dentro, tu cuerpo hace..."). CERO tono de vendedor exagerado.',
      'ESTÉTICA REAL DE ZACK D. FILMS (NO Pixar-cute ni chibi): personajes 3D semi-realistas estilo Blender / Unreal / Character Creator con proporciones humanas reales, piel táctil con poros y subsurface scattering, manos detalladas, expresiones intensas y lente gran angular muy cerca de la acción.',
      'ALTERNA LOS 3 PLANOS REALES DEL CANAL entre escenas (NUNCA mezcles 2 tipos de plano ni hagas collage en una misma escena; cada imagePrompt = 1 solo plano 9:16): Escena tipo A = personaje 3D en acción/analogía cotidiana frente a un degradado radial azul cielo → blanco brillante con luz high-key (sin cortes anatómicos en esa escena); Escena tipo B = corte transversal macro anatómico 3D húmedo y brillante llenando todo el frame con partículas/burbujas mostrando el mecanismo por dentro; Escena tipo C = escenario 3D contextual realista (oficina, cocina, cuarto) o revelación hero del producto real.',
      'El hook (escena 1) arranca directo en la acción cotidiana o el síntoma SIN mostrar el producto todavía para frenar el scroll; el producto real entra con precisión fotográfica en el giro explicativo.',
      'LEY ESTRICTA DE VOCABULARIO (comprobada en Nano Banana): NUNCA escribas la palabra "stage" en imagePrompt (genera tarimas con reflectores). En planos de estudio describe "seamless radial sky-blue to soft-white backdrop, zero ceiling, zero walls, zero platform edge".',
      'En motionPrompt describe 1 movimiento de cámara limpio y cercano + 1 acción física/mecánica concreta (burbujas avanzando por el corte transversal, mano apretando el objeto), 24fps fluido, sin texto ni subtítulos generados.',
    ].join('\n'),
    worldBible: ZACK_D_INFINITE_WORLD_RULE,
    defaultHookBanner: 'LO QUE PASA POR DENTRO',
    bannedImageTokens: ['stage'],
  }),

  claymation: Object.freeze({
    id: 'claymation',
    name: 'Claymation Artesanal',
    scriptRules: [
      'FORMATO CLAYMATION ARTESANAL: cada escena debe leerse como una miniatura física hecha a mano en plastilina real fotografiada con lente macro, nunca CGI liso ni plástico brillante.',
      'Guion ágil, visual y memorable en español latino natural (Hook visual exagerado del problema -> causa -> descubrimiento del producto -> transformación -> oferta/CTA).',
      'En imagePrompt describe SIEMPRE plastilina mate-satinada con ligeras marcas de pulgar y estrías finas de herramienta, manos gruesas redondeadas de plastilina SIN uñas realistas, ropa de tela tejida con costuras reales, sombras reales de set miniatura y cámara DENTRO del mundo miniatura (nunca mostrar mesa de trabajo ni bordes del set). Materiales como vidrio, líquido, metal o fuego descríbelos como "sculpted as a professional clay imitation of [material]".',
      'Expresa emociones con mecánica facial visible (cejas esculpidas fruncidas, párpados caídos, comisuras de la boca, inclinación de cabeza), no solo adjetivos abstractos.',
      'En las escenas de producto (`isProduct: true`), conserva la silueta, colores y etiqueta impresa real del empaque dentro del set de plastilina.',
      'En motionPrompt especifica 1 acción concreta de principio a fin + 1 movimiento de cámara suave y fluido 24fps (NUNCA uses palabras como "stop-motion", "choppy" o "flicker" para evitar parpadeo en video).',
    ].join('\n'),
    styleBlock: CLAYMATION_STYLE_BLOCK,
    physicalityTail: CLAYMATION_PHYSICALITY_TAIL,
    defaultHookBanner: 'ASÍ SE SIENTE TODOS LOS DÍAS',
    bannedImageTokens: [],
  }),

  crochet_3d: Object.freeze({
    id: 'crochet_3d',
    name: 'Crochet Diorama 3D',
    scriptRules: [
      'FORMATO CROCHET AD DIORAMA: todo el anuncio ocurre en un mundo miniatura diorama 100% tejido a mano en estambre y crochet, con puntadas visibles en cada superficie, personaje y fondo.',
      'Guion persuasivo, sensorial y humano en español latino natural (Hook -> dolor/frustración visible -> descubrimiento del producto -> alivio/satisfacción -> CTA).',
      'REGLAS CRÍTICAS DE PRODUCCIÓN CROCHET: (1) Encuadra SIEMPRE el mundo como "stop-motion animation diorama scene, handmade knitted and crocheted miniature world". (2) NUNCA escribas "knitted skin" directamente. (3) Usa poses simples de cuerpo y brazos (de pie, sentado, gesto de un solo brazo — evita poses complejas de dedos).',
      '(4) Para aroma, energía, hidratación o efectos de partículas, NUNCA uses humo ni chispas CGI: usa "a small handful of floating yarn ball orbs" del color del producto (ámbar aroma, azul hidratación, verde herbal, dorado energía) o reacciones faciales del personaje (olfatear, sonreír, fruncir el ceño).',
      '(5) Usa UNA sola fuente de luz natural motivada por escena (ej. "soft natural light from a small diorama window to the left" o "warm soft glow from tiny crocheted streetlamps") — NUNCA studio lighting, ring light ni HDR.',
      'En motionPrompt describe 1 movimiento principal pausado + elementos secundarios estables + cámara fija o push lento, cerrando con la preservación estricta de textura tejida en cada frame.',
    ].join('\n'),
    universalPositive: CROCHET_UNIVERSAL_POSITIVE,
    i2vClosingLine: CROCHET_I2V_CLOSING_LINE,
    defaultHookBanner: 'MIRA ESTA DIFERENCIA',
    bannedImageTokens: ['knitted skin', 'studio lighting', 'ring light', 'HDR'],
  }),
});

export function getConceptPlaybook(styleModule) {
  const key = String(styleModule || '').trim();
  return CONCEPT_PLAYBOOKS[key] || null;
}

export function buildScriptSystemPrompt({ styleModule = 'ugc_realista', targetSeconds = 35 } = {}) {
  const playbook = getConceptPlaybook(styleModule);
  const baseHeader =
    'Eres director creativo senior de Meta Ads y TikTok Ads virales en México/LATAM (estilo retención máxima, CERO comerciales aburridos de radio/TV). ' +
    'Devuelve SOLO JSON válido (sin markdown) con esta estructura exacta: ' +
    '{"hookBanner":"TEXTO CORTO MAYUSCULAS MAX 38 CHARS","heroCharacterPrompt":"clean English 1:1 portrait prompt for ONE unique protagonist tailored to this brief (or null if product-only)","scenes":[{"text":"frase ultra directa y natural en español mexicano de 6-10 palabras (~2.5-3.2 seg)","imagePrompt":"detailed English 9:16 single full-frame visual prompt, strictly zero text overlays, zero captions, zero watermarks","motionPrompt":"slow smooth steady 24fps camera motion, zero flicker, no lipsync, no text","transition":"cut","isProduct":false,"useHeroCharacter":true}]}. ' +
    `Duración objetivo: ~${targetSeconds} segundos en formato vertical 9:16 con CORTES RÁPIDOS (cada escena dura ~2.5 a 3.3 segundos, nunca diapositivas lentas de 6 segundos). ` +
    'LEY ANTI-COMERCIAL GENÉRICO: cuenta una HISTORIA REAL con tensión, humor o mecanismo visual impactante (NUNCA una lista aburrida de características). ' +
    'PROHIBIDO usar frases clichés ("solución integral", "revolucionario", "pide la tuya hoy mismo", "transforma tu vida") y PROHIBIDO deletrear dominios en voz alta ("punto eme equis", "punto com"). ' +
    'Usa cierres nativos de Reels/TikTok ("Link aquí abajo si quieres probarlo", o remate memorable de la historia). ' +
    'Marca isProduct=true en las escenas donde aparece el producto real (mínimo 1-2 escenas en el giro/cierre). ' +
    'NUNCA incluyas texto, subtítulos, letras ni logos de apps dentro de imagePrompt o motionPrompt.';

  if (!playbook) {
    return (
      baseHeader +
      '\nEstructura recomendada: Hook -> Problema -> Solución -> Beneficio -> CTA.'
    );
  }

  return `${baseHeader}\n\nPLAYBOOK OBLIGATORIO DEL CONCEPTO (${playbook.name}):\n${playbook.scriptRules}`;
}

/**
 * Deterministically enforces each concept playbook's non-negotiable visual
 * and motion invariants on generated scenes before sending to Modal GPUs.
 */
export function enforcePlaybookPromptGuards(scenes, styleModule) {
  if (!Array.isArray(scenes) || scenes.length === 0) return [];
  const mod = String(styleModule || '').trim();

  return scenes.map((raw) => {
    const sc = { ...raw };
    let img = String(sc.imagePrompt || '').trim();
    let mot = String(sc.motionPrompt || '').trim();

    if (mod === 'skeleton_3d') {
      // Only inject default skeleton bible as fallback when the prompt doesn't already specify a custom skeleton design
      const hasCustomSkeleton = /\b(skeleton|skull|bones|x-?ray\s+skeleton|ribcage)\b/i.test(img);
      const isProductOnly = sc.useHeroCharacter === false || /\b(packshot|bottle only|jar only|macro product|cutaway)\b/i.test(img);
      if (!hasCustomSkeleton && !isProductOnly) {
        img = `${SKELETON_CHARACTER_BIBLE} ${img}`.trim();
      }
      if (!/9:16/i.test(img)) img = `9:16 vertical cinematic 3D animated render. ${img}`;
    } else if (mod === 'zack_d_3d') {
      // Vocabulary law (proven on Nano Banana): "stage" triggers TV platform + spotlights
      img = img.replace(/\bstage\b/gi, 'seamless sky-blue backdrop');
      mot = mot.replace(/\bstage\b/gi, 'seamless sky-blue backdrop');
      if (!/zero platform edge|cross-section cutaway/i.test(img)) {
        img = `${img} ${ZACK_D_INFINITE_WORLD_RULE}`.trim();
      }
    } else if (mod === 'claymation') {
      if (!/hand-sculpted plasticine/i.test(img)) {
        img = `${CLAYMATION_STYLE_BLOCK} ${img}`.trim();
      }
      if (!/no realistic fingernails/i.test(img)) {
        img = `${img} ${CLAYMATION_PHYSICALITY_TAIL}`.trim();
      }
      // Keep H3 LightX2V ripple-free (strip jitter tokens)
      mot = mot.replace(/\b(stop[\s-]*motion|choppy|flicker\w*|strobe)\b/gi, 'smooth fluid');
      if (!/zero flicker/i.test(mot)) {
        mot = `${mot} Smooth fluid 24fps 3D claymation motion, steady lighting, zero flicker, no text.`.trim();
      }
    } else if (mod === 'crochet_3d') {
      img = img
        .replace(/\bknitted skin\b/gi, 'yarn-textured character')
        .replace(/\b(studio lighting|ring light|HDR)\b/gi, 'soft natural diorama window light');
      if (!/fully crocheted and knitted/i.test(img)) {
        img = `${img} ${CROCHET_UNIVERSAL_POSITIVE}`.trim();
      }
      if (!/remains fully crocheted and knitted/i.test(mot)) {
        mot = `${mot} ${CROCHET_I2V_CLOSING_LINE}`.trim();
      }
    }

    if (!/zero text overlays|no text,\s*no captions/i.test(img)) {
      img = `${img}, ${NO_TEXT_SUFFIX}.`.replace(/\.\s*,/, ',');
    }

    sc.imagePrompt = img;
    sc.motionPrompt = mot || 'Slow smooth steady 24fps camera push-in, single clear action, zero flicker, no lipsync, no text.';
    return sc;
  });
}
