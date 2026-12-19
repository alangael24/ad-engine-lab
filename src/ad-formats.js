/**
 * CreativeRush AI — Biblioteca de Formatos Ganadores de E-commerce (24 Blueprints).
 *
 * Combines our 13 original Meta Ad Library viral formats + 11 essential direct-response
 * e-commerce workhorse formats (UGC PAS, Us vs Them, 3 Reasons Why, TikTok Comment Reply,
 * Founder Story, Before & After Proof, Unboxing First Reaction, Street Vox Pop, Myth Buster,
 * Green-Screen Reaction, and ASMR Sensory Macro).
 *
 * Every format includes beat-by-beat script architecture, spoken pacing (`avgCutSeconds`),
 * funnel stage (`TOF`/`MOF`/`BOF`), Mexican/LATAM hook templates, and recommended editing,
 * voice, and visual style defaults.
 *
 * 100% Cloudflare Workers compatible (zero Node built-ins).
 */

const RAW_AD_FORMATS = [
  // =========================================================================
  // 1-13: Original Proven Meta Ad Library Formats (IDs 100% preserved)
  // =========================================================================
  {
    id: 'skeleton_bathroom_hook',
    name: 'Esqueleto 3D Surreal en Baño',
    category: 'pattern_interrupt',
    funnelStage: 'TOF',
    scriptFramework: 'Curiosity-Progression',
    avgCutSeconds: 2.9,
    hasProduct: true,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_vendedor_dr_mx',
    recommendedStyleModule: 'skeleton_3d',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Interruptor visual surrealista con un esqueleto 3D en un baño cotidiano sosteniendo el producto.',
    targetCpaGoal: 'Detener scroll en tráfico frío (CTR ultra alto)',
    hookPattern: 'Abre en 0-2s con un esqueleto 3D anatómico realista en el espejo del baño rompiendo el patrón del feed.',
    hookTemplates: [
      '¿Qué pasaría si usaras [producto] todos los días durante 30 días?',
      'Día 1 ignorando [problema]… espera a ver cómo acabas en el Día 30.',
      'Nadie aguanta 7 días así… hasta que cambia esto en su rutina.',
    ],
    visualDirection:
      'Photorealistic 3D anatomical skeleton standing in a warmly lit everyday home bathroom mirror scene, holding or reaching for the real client product with verbatim packaging typography, natural smartphone realism blended with crisp CGI.',
    motionDirection:
      'Smooth fluid 24fps handheld smartphone motion, subtle confident gesture showing the product toward the lens, steady bathroom lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Pattern-interrupt hook with 3D skeleton reacting to the daily problem in the bathroom.',
      '3-10s: Reveal why conventional habits fail using visual exaggeration.',
      '10-22s: Introduce the client product clearly in hand with crisp readable label.',
      '22-30s: Direct benefit payoff and urgency CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Pregunta Curiosity-Gap', durationSec: 2.8, maxWords: 10, showProduct: false, goal: 'Frenar el scroll con pregunta en presente + imagen surreal' },
      { role: 'escalation_1', label: 'Día 1 / Síntoma visceral', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Mostrar físicamente el dolor cotidiano sin clichés' },
      { role: 'escalation_2', label: 'Día 7 / Por qué lo común falla', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Mini-loop de retención elevando la tensión' },
      { role: 'turn', label: 'El Giro (entra el producto)', durationSec: 3.2, maxWords: 11, showProduct: true, goal: 'Presentar el producto como la respuesta concreta al loop' },
      { role: 'mechanism', label: 'Día 14 / Mecanismo visible', durationSec: 3.0, maxWords: 11, showProduct: true, goal: 'Traducir el ingrediente o función en efecto físico visible' },
      { role: 'payoff', label: 'Día 30 / Transformación', durationSec: 3.0, maxWords: 10, showProduct: false, goal: 'Remate emocional o cómico del antes vs después' },
      { role: 'cta', label: 'Cierre nativo + oferta', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'CTA conversacional sin sonar a comercial de radio' },
    ],
    bestFor: ['pattern-interrupt', 'suplementos', 'salud', 'cuidado-personal', 'ecommerce'],
  },

  {
    id: 'warehouse_gloved_unboxing',
    name: 'Empaque POV en Bodega (Guantes Negros ASMR)',
    category: 'product_demo',
    funnelStage: 'MOF',
    scriptFramework: 'Tactile-Demand-Proof',
    avgCutSeconds: 2.7,
    hasProduct: true,
    recommendedEditingStyle: 'dynamic_product_promo',
    recommendedVoice: 'latam_explicadora_pro',
    recommendedStyleModule: 'producto_pro',
    recommendedImageEngine: 'nano_banana',
    tagline: 'POV táctil en bodega empacando pedidos reales con guantes de nitrilo negros, ritmo ágil y efecto ASMR.',
    targetCpaGoal: 'Elevar deseo por producto físico + prueba de demanda real',
    hookPattern: 'Arranca en 0-2s con manos en guantes negros tomando el producto de una estantería repleta de pedidos.',
    hookTemplates: [
      'Acompáñame a empacar el pedido #412 de [producto] que casi se agota.',
      'Por esto todo el mundo está pidiendo dos cajas de [producto] esta semana.',
      'Mira todo lo que incluye tu paquete antes de que cerremos lote hoy.',
    ],
    visualDirection:
      'First-person POV overhead tabletop shot in a clean fulfillment warehouse, hands wearing matte black nitrile gloves unboxing and inspecting the client product with crystal-clear printed packaging label, crisp overhead studio LED lighting.',
    motionDirection:
      'Smooth fluid 24fps POV tactile unboxing motion, crisp deliberate hand placement of product and accessories into shipping box, steady lighting, zero flicker.',
    sceneStructure: [
      '0-3s: POV black-gloved hands grabbing the hero product off a stacked fulfillment shelf.',
      '3-12s: Rapid tactile close-ups highlighting build quality, texture, and included extras.',
      '12-22s: Proof of demand (packing multiple orders) + key differentiators.',
      '22-30s: Sealing the box with clear offer and shipping CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'POV Agarrando el Pedido', durationSec: 2.6, maxWords: 10, showProduct: true, goal: 'Abrir en acción empacando para generar curiosidad instantánea' },
      { role: 'feature_1', label: 'Detalle Calidad / Material', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Mostrar textura/acabado en macro sin palabrería' },
      { role: 'feature_2', label: 'Qué Incluye + Extra', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Apilar valor percibido mostrando piezas reales' },
      { role: 'social_proof', label: 'Prueba de Demanda', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Mostrar fila de pedidos / reposición real' },
      { role: 'objection', label: 'Envío / Garantía', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Eliminar fricción de compra online' },
      { role: 'cta', label: 'Sellando Caja + CTA', durationSec: 2.8, maxWords: 9, showProduct: true, goal: 'Cierre ágil con urgencia real de stock' },
    ],
    bestFor: ['ecommerce', 'unboxing', 'asmr', 'ofertas', 'social-proof'],
  },

  {
    id: 'hospital_medical_drama',
    name: 'Drama Médico / Escena de Clínica',
    category: 'story_drama',
    funnelStage: 'TOF',
    scriptFramework: 'High-Stakes-Story',
    avgCutSeconds: 3.3,
    hasProduct: false,
    recommendedEditingStyle: 'direct_response_dr',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Escena dramática en clínica o consultorio que eleva la urgencia del problema antes de revelar la solución.',
    targetCpaGoal: 'Captar audiencia con dolor urgente (salud, bienestar, ergonomía)',
    hookPattern: 'Inicia con un momento de alta tensión emocional en consultorio o sala de espera que despierta curiosidad inmediata.',
    hookTemplates: [
      'El error silencioso que casi todos ignoran hasta que ya les duele diario.',
      'Lo primero que me preguntaron en consulta me dejó helado…',
      'Si te pasa esto todas las noches, no es normal y aquí está la causa.',
    ],
    visualDirection:
      'Cinematic realistic clinic or hospital consultation room, empathetic specialist and concerned patient in soft clinical daylight, shallow depth of field, authentic documentary drama framing without text overlays.',
    motionDirection:
      'Smooth fluid 24fps slow dramatic push-in, subtle realistic facial micro-expressions and measured hand gestures, steady clinical lighting, zero flicker.',
    sceneStructure: [
      '0-3s: High-stakes clinical hook statement that stops viewers experiencing the symptom.',
      '3-12s: Emotional backstory explaining the hidden root cause most people ignore.',
      '12-24s: Turning point introducing the simple daily solution and mechanism.',
      '24-35s: Reassuring transformation and clear direct-response CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Momento de Tensión', durationSec: 3.2, maxWords: 11, showProduct: false, goal: 'Llamar directamente al síntoma real en los primeros 3 s' },
      { role: 'root_cause', label: 'Causa Oculta', durationSec: 3.4, maxWords: 12, showProduct: false, goal: 'Explicar por qué las soluciones rápidas solo tapan el síntoma' },
      { role: 'turning_point', label: 'Punto de Quiebre', durationSec: 3.2, maxWords: 11, showProduct: false, goal: 'Cambiar el marco mental antes de mostrar el producto' },
      { role: 'solution', label: 'Revelación + Mecanismo', durationSec: 3.4, maxWords: 12, showProduct: true, goal: 'Explicar en lenguaje simple cómo actúa el producto' },
      { role: 'relief', label: 'Alivio Cotidiano', durationSec: 3.2, maxWords: 11, showProduct: false, goal: 'Escena de recuperación y tranquilidad real' },
      { role: 'cta', label: 'Recomendación + Garantía', durationSec: 3.2, maxWords: 10, showProduct: true, goal: 'CTA sereno y confiable con respaldo' },
    ],
    bestFor: ['storytelling', 'salud', 'bienestar', 'vsl', 'direct-response'],
  },

  {
    id: 'whiteboard_2d_explainer',
    name: 'Explicador 2D Dibujado a Mano (Whiteboard)',
    category: 'educational',
    funnelStage: 'TOF',
    scriptFramework: 'Visual-Diagram-Breakdown',
    avgCutSeconds: 3.2,
    hasProduct: false,
    recommendedEditingStyle: 'editorial_minimal',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Ilustraciones limpias estilo marcador sobre pizarrón blanco que simplifican un mecanismo complejo en segundos.',
    targetCpaGoal: 'Educar tráfico frío y bajar costo por clic en productos con mecanismo único',
    hookPattern: 'Comienza con un diagrama simple dibujado a mano que expone un error común en el primer segundo.',
    hookTemplates: [
      'Te explico en 30 segundos por qué sigues tirando dinero en [categoría].',
      'Dibuja estas dos líneas y vas a entender por qué [problema] no se quita.',
      'La diferencia entre [opción común] y [producto] explicada con palitos.',
    ],
    visualDirection:
      'Clean minimalist 2D hand-drawn black-and-accent marker sketch illustration on a bright matte whiteboard background, expressive stick-figure or editorial line-art visual metaphors, clean negative space, zero garbled text.',
    motionDirection:
      'Smooth fluid 24fps gentle overhead framing over crisp whiteboard illustration, subtle progressive visual reveal, steady bright exposure, zero flicker.',
    sceneStructure: [
      '0-3s: Simple visual diagram hook contrasting the myth vs reality.',
      '3-14s: Step-by-step visual breakdown of why old methods stall.',
      '14-24s: Clean sketch illustrating how the new mechanism works effortlessly.',
      '24-32s: Summary takeaway and direct call to action.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Mito vs Realidad en Pizarrón', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Prometer claridad inmediata en 30 segundos' },
      { role: 'problem_diagram', label: 'Por Qué Falla lo Tradicional', durationSec: 3.2, maxWords: 12, showProduct: false, goal: 'Visualizar el cuello de botella con metáfora simple' },
      { role: 'mechanism_diagram', label: 'El Mecanismo Nuevo', durationSec: 3.4, maxWords: 12, showProduct: true, goal: 'Conectar el mecanismo con el producto real' },
      { role: 'proof', label: 'Resultado Medible', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Traducir la teoría en ahorro o resultado diario' },
      { role: 'cta', label: 'Resumen + CTA Directo', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Cierre lógico y sin humo' },
    ],
    bestFor: ['educativo', 'saas', 'finanzas', 'salud', 'infoproductos'],
  },

  {
    id: 'dark_authority_monologue',
    name: 'Monólogo Autoridad Senior (Claroscuro Cine)',
    category: 'authority',
    funnelStage: 'MOF',
    scriptFramework: 'Contrarian-Authority',
    avgCutSeconds: 3.5,
    hasProduct: false,
    recommendedEditingStyle: 'cinematic_story',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Retrato cinematográfico en claroscuro donde un referente senior habla directo a cámara con máxima credibilidad.',
    targetCpaGoal: 'Convertir clientes escépticos y justificar ticket medio/alto',
    hookPattern: 'Toma cerrada a cámara con iluminación dramática y una verdad incómoda entregada con calma absoluta.',
    hookTemplates: [
      'Nadie en la industria de [categoría] quiere que sepas este detalle.',
      'Después de ver cientos de casos, te puedo asegurar que esto sobra.',
      'Deja de comprar por moda y fíjate en una sola cosa antes de pagar.',
    ],
    visualDirection:
      'High-contrast chiaroscuro 35mm cinema portrait of a seasoned, trustworthy senior expert looking directly into the lens in a dark wood-toned study, soft Rembrandt key light, rich shadows, natural skin texture.',
    motionDirection:
      'Smooth fluid 24fps ultra-steady slow camera push-in, calm authoritative facial delivery with minimal head rotation, steady dramatic studio lighting, zero flicker.',
    sceneStructure: [
      '0-4s: Calm contrarian hook challenging conventional industry wisdom.',
      '4-15s: Authoritative explanation backed by years of experience or clear logic.',
      '15-26s: Present the brand approach as the disciplined, proven standard.',
      '26-35s: Confident, low-hype closing CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Verdad Incómoda Serena', durationSec: 3.4, maxWords: 11, showProduct: false, goal: 'Autoridad instantánea sin gritar ni sobreactuar' },
      { role: 'diagnosis', label: 'Diagnóstico Experto', durationSec: 3.6, maxWords: 12, showProduct: false, goal: 'Desmontar el error estándar de la industria' },
      { role: 'standard', label: 'El Estándar Correcto', durationSec: 3.4, maxWords: 12, showProduct: true, goal: 'Introducir el producto como consecuencia lógica' },
      { role: 'proof', label: 'Respaldo Concreto', durationSec: 3.4, maxWords: 11, showProduct: true, goal: 'Dato técnico, garantía o experiencia real' },
      { role: 'cta', label: 'Invitación Sobria', durationSec: 3.2, maxWords: 10, showProduct: true, goal: 'Cierre elegante de alta confianza' },
    ],
    bestFor: ['autoridad', 'b2b', 'premium', 'consultoria', 'salud'],
  },

  {
    id: 'podcast_studio_clip',
    name: 'Clip de Podcast 2 Hosts (Espejo 180° + Letterbox Nativo)',
    category: 'authority',
    funnelStage: 'TOF',
    scriptFramework: 'Overheard-Insight',
    avgCutSeconds: 4.3,
    hasProduct: true,
    nativeYappingMode: true,
    podcastMirrorSetMode: true,
    letterboxHookPill: true,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_ideogram46',
    tagline: 'Conversación ultra-realista de 2 hosts frente a frente en el mismo set (regla 180° con espejo hflip), L-cuts de reacción, B-roll real del producto y cierre orgánico sin end-card.',
    targetCpaGoal: 'Máxima naturalidad orgánica en tráfico frío/tibio estilo clip viral de podcast',
    hookPattern: 'Entra a mitad de una plática real tipo Reddit con encuadre nativo 4:5 + Hook Pill blanco arriba, sin sonar a comercial ni usar preguntas plantadas.',
    hookTemplates: [
      '—¿Neta te despertabas todos los días a las tres de la mañana? —Sí, meses así…',
      '—Yo juraba que era puro estrés, hasta que entendí qué estaba pasando realmente.',
      '—Mi hermana me pasó esto, [producto] creo que se llama… y al tercer día cambió todo.',
    ],
    visualDirection:
      'Authentic candid real-life home/studio podcast medium close-up, STRICTLY ZERO text or logos anywhere on mic or background so 180-degree hflip works cleanly. Host A sits on LEFT facing RIGHT (->) and Host B uses the exact same unbranded room/light/boom-mic reference with contrasting outfit, flipped horizontally (hflip) to face LEFT (<-). Present the product in one of two proven organic ways: (A) 2 fast 1.5-2s context-driven lifestyle/outcome B-roll micro-cuts (real human symptom/relief/ritual matching the conversation — NEVER static tabletop bottle packshots) BEFORE returning to the hosts in the studio to close, OR (B) a sleek floating Diary-of-a-CEO editorial PiP card (`editorial_pip`) top-right for 3-4s while hosts keep talking uninterrupted. NEVER use a static graphic end-card.',
    motionDirection:
      'Static locked-off DSLR podcast camera matching first frame throughout, no cuts, no zoom, one speaker only with natural pauses as if listening, separate Line/Delivery direction, consistent verbatim voice description per speaker, low steady podcast room tone, zero background music, zero flicker.',
    sceneStructure: [
      '0-4.5s: Host A (Left -> Right) drops genuine mid-conversation surprise/question (ZERO product).',
      '4.5-9.5s: Host B (hflip Right -> Left) shares relatable everyday frustration with 1s L-cut reaction to Host A nodding.',
      '9.5-14.5s: Host A reacts empathetically; Host B casually mentions product off-hand ("creo que se llama...") — optionally popping a sleek top-right editorial PiP card.',
      '14.5-18.5s: 2 fast 1.5-2s context-driven lifestyle/outcome B-roll micro-cuts (symptom -> relief/ritual, NOT static jar tabletop) narrated by Host B cloned voice.',
      '18.5-22s: Return to Host A/B in the studio with a 100% authentic conversational reaction/takeaway (STRICTLY FORBIDDEN: asking "pásame el link" or sounding like a CTA ad; ZERO static end-card).',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Host A: Pregunta Real en Vivo', durationSec: 4.3, maxWords: 14, showProduct: false, goal: 'Entrar a mitad de conversación real con disbelief genuino (Host A -> derecha)' },
      { role: 'agitate', label: 'Host B: Dolor Real + L-Cut Reacción', durationSec: 4.8, maxWords: 16, showProduct: false, goal: 'Describir el síntoma con lenguaje cotidiano de Reddit (Host B <- izquierda)' },
      { role: 'turn', label: 'Host B: Mención Anti-Venta (+ PiP opcional)', durationSec: 4.8, maxWords: 16, showProduct: false, goal: 'Mención casual off-mic ("mi hermana me pasó..., creo que se llama...") con opción de tarjeta editorial_pip limpia sin cortar diálogo' },
      { role: 'payoff', label: 'Micro-Cortes Contextuales de Vida Real', durationSec: 3.6, maxWords: 12, showProduct: true, goal: '2 micro-cortes rápidos de 1.5-2s mostrando el contexto/resultado humano real (NO frasco estático) con voz clonada de Host B' },
      { role: 'close', label: 'Regreso al Estudio (Reacción Genuina)', durationSec: 3.8, maxWords: 12, showProduct: false, goal: 'Cerrar en el estudio con reacción humana orgánica ("qué coraje no haber sabido antes"); PROHIBIDO pedir el link o meter end-card estático' },
    ],
    bestFor: ['podcast', 'autoridad', 'suplementos', 'skincare', 'servicios', 'nativo', 'tiktok'],
  },

  {
    id: 'low_angle_temptation_pov',
    name: 'Hook POV Ángulo Ultra-Bajo (Tentación / Dolor)',
    category: 'story_drama',
    funnelStage: 'TOF',
    scriptFramework: 'Relatable-POV-Relief',
    avgCutSeconds: 2.9,
    hasProduct: false,
    recommendedEditingStyle: 'cinematic_story',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Encuadre inmersivo desde ángulo ultra-bajo (refrigerador, escritorio, piso) que captura el momento exacto del dolor o antojo.',
    targetCpaGoal: 'Alta retención 0-3s por empatía visual inmediata',
    hookPattern: 'Cámara colocada dentro del objeto o superficie mirando hacia arriba al rostro del protagonista en pleno dilema.',
    hookTemplates: [
      'Otra vez a las 11 de la noche luchando con [problema]…',
      'Esa cara cuando sabes que [hábito viejo] te va a cobrar factura mañana.',
      'POV: llevas meses prometiendo que esta semana sí arreglas [problema].',
    ],
    visualDirection:
      'Dramatic ultra-low-angle POV camera looking upward from inside a glowing fridge, open drawer, or tabletop toward a relatable person hesitating in natural candid lighting, wide-angle cinematic lens immersion.',
    motionDirection:
      'Smooth fluid 24fps immersive static-to-subtle-tilt POV shot, expressive relatable reaction looking down into frame, steady practical lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Ultra-low-angle POV capturing the relatable everyday temptation or pain trigger.',
      '3-12s: Relatable inner monologue describing the recurring frustration.',
      '12-22s: Shift to brighter everyday relief after adopting the product/habit.',
      '22-30s: Emotional payoff and clear CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'POV del Dilema Real', durationSec: 2.8, maxWords: 10, showProduct: false, goal: 'Identificación instantánea en el segundo 1' },
      { role: 'monologue', label: 'Monólogo Interno', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Poner en palabras lo que el cliente ya piensa' },
      { role: 'shift', label: 'Cambio de Escena + Producto', durationSec: 3.0, maxWords: 11, showProduct: true, goal: 'Contraste lumínico y emocional al usar el producto' },
      { role: 'payoff', label: 'Sensación de Alivio', durationSec: 3.0, maxWords: 10, showProduct: false, goal: 'Mostrar la nueva rutina sin fricción' },
      { role: 'cta', label: 'Cierre Cercano', durationSec: 2.9, maxWords: 10, showProduct: true, goal: 'CTA amigable y directo' },
    ],
    bestFor: ['hook-visual', 'nutricion', 'habitos', 'hogar', 'storytelling'],
  },

  {
    id: 'biocgi_internal_mechanism',
    name: 'Bio-CGI 3D Mecanismo Interno / Macro Científico',
    category: 'educational',
    funnelStage: 'TOF',
    scriptFramework: 'Mechanism-First',
    avgCutSeconds: 2.9,
    hasProduct: false,
    recommendedEditingStyle: 'clinical_authority',
    recommendedVoice: 'latam_explicadora_pro',
    recommendedStyleModule: 'zack_d_3d',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Visualización científica 3D en macro que hace visible lo invisible: cómo actúa tu solución por dentro.',
    targetCpaGoal: 'Diferenciar tu producto por mecanismo único (estilo Zack D. Films)',
    hookPattern: 'Zoom macro 3D hiper-limpio mostrando el bloqueo, desgaste o proceso interno en los primeros 2 segundos.',
    hookTemplates: [
      'Esto es lo que realmente pasa por dentro cuando usas [algo cotidiano]…',
      'A simple vista parece limpio, pero en macro pasa esto todos los días.',
      'Cuando cambias esto, en 60 segundos ocurre esta reacción por dentro.',
    ],
    visualDirection:
      'High-end 3D scientific macro CGI visualization showing internal microscopic mechanism, clean luminous particles clearing a bottleneck or restoring balance, sleek clinical backdrop, zero text overlays.',
    motionDirection:
      'Smooth fluid 24fps seamless macro camera glide forward through luminous 3D microscopic structures, steady clinical illumination, zero flicker.',
    sceneStructure: [
      '0-3s: Macro 3D visual of the invisible problem happening beneath the surface.',
      '3-12s: Clear explanation of why surface-level fixes fail to reach the root.',
      '12-22s: Luminous 3D mechanism reveal showing the active ingredient/technology at work.',
      '22-30s: Tangible real-world outcome and CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Macro del Problema Invisible', durationSec: 2.8, maxWords: 10, showProduct: false, goal: 'Frenar scroll mostrando lo invisible en 3D factual' },
      { role: 'why_fails', label: 'Por Qué lo Superficial Falla', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Explicar causa-efecto sin tono de vendedor' },
      { role: 'mechanism', label: 'Corte Transversal en Acción', durationSec: 3.2, maxWords: 11, showProduct: true, goal: 'Mostrar cómo actúa el producto paso a paso' },
      { role: 'outcome', label: 'Resultado Visible Fuera', durationSec: 2.9, maxWords: 10, showProduct: true, goal: 'Conectar el mecanismo interno con el beneficio diario' },
      { role: 'cta', label: 'Cierre Factual', durationSec: 2.9, maxWords: 9, showProduct: true, goal: 'CTA limpio y creíble' },
    ],
    bestFor: ['mecanismo', 'suplementos', 'skincare', 'tecnologia', 'limpieza'],
  },

  {
    id: 'slice_of_life_skit',
    name: 'Conversación Espontánea 2 Personas (Barbería / Café)',
    category: 'ugc_native',
    funnelStage: 'MOF',
    scriptFramework: 'Objection-Dialogue',
    avgCutSeconds: 2.8,
    hasProduct: false,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Diálogo casual entre dos personas en un entorno real (café, barbería, cocina) con cero sensación de comercial.',
    targetCpaGoal: 'Derribar la objeción #1 de forma orgánica y conversacional',
    hookPattern: 'Una pregunta espontánea entre amigos/colegas en un lugar cotidiano que dispara curiosidad inmediata.',
    hookTemplates: [
      'Oye, neta dime qué estás usando porque se te nota cañón el cambio.',
      'Yo tampoco creía en [categoría] hasta que me prestaron probar esto.',
      '—¿No está caro? —Haz cuentas de cuánto llevas gastado en cosas que no sirven.',
    ],
    visualDirection:
      'Candid smartphone UGC medium two-shot of two relatable LATAM adults chatting naturally in a sunlit neighborhood cafe or barbershop, authentic casual wardrobe, natural ambient daylight, realistic skin texture.',
    motionDirection:
      'Smooth fluid 24fps natural handheld smartphone feel, expressive conversational reactions and nods between two speakers, steady natural light, zero flicker.',
    sceneStructure: [
      '0-3s: Casual overheard question ("¿Qué te hiciste / qué estás usando?") in a real setting.',
      '3-12s: Skeptical friend pushes back with the top buyer objection.',
      '12-22s: Honest peer-to-peer explanation of the real experience and result.',
      '22-30s: Friendly recommendation CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Pregunta Espontánea', durationSec: 2.7, maxWords: 10, showProduct: false, goal: 'Entrar en plática real entre amigos' },
      { role: 'objection', label: 'Empuje del Escéptico', durationSec: 2.9, maxWords: 11, showProduct: false, goal: 'Decir en voz alta la duda exacta del comprador' },
      { role: 'rebuttal', label: 'Respuesta Honesta + Producto', durationSec: 3.0, maxWords: 11, showProduct: true, goal: 'Responder con experiencia tangible y mostrar el producto' },
      { role: 'payoff', label: 'Reacción Convencida', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Validación boca a boca natural' },
      { role: 'cta', label: 'Recomendación Directa', durationSec: 2.8, maxWords: 9, showProduct: true, goal: 'Cierre sin fricción' },
    ],
    bestFor: ['ugc', 'nativo', 'objeciones', 'boca-a-boca', 'tiktok'],
  },

  {
    id: 'kitchen_science_demo',
    name: 'Experimento Casero Viral (Metáfora Visual)',
    category: 'product_demo',
    funnelStage: 'TOF',
    scriptFramework: 'Visual-Proof-Test',
    avgCutSeconds: 2.8,
    hasProduct: false,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_juvenil_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Demostración visual en barra de cocina usando vasos, agua u objetos simples para probar el beneficio sin palabras.',
    targetCpaGoal: 'Retención máxima con prueba visual que se entiende hasta en silencio',
    hookPattern: 'Experimento visual instantáneo en 2 vasos transparentes sobre la mesa de cocina que retiene hasta ver el resultado.',
    hookTemplates: [
      'Haz esta prueba de 10 segundos en casa y vas a entender todo.',
      'Mira lo que pasa cuando pones [opción normal] contra [producto] en agua.',
      'No me creas a mí, mira la diferencia en estos dos vasos.',
    ],
    visualDirection:
      'Authentic smartphone tabletop shot on a bright real kitchen counter showing a simple side-by-side visual metaphor experiment with clear glass beakers, water, or everyday household props in natural window daylight.',
    motionDirection:
      'Smooth fluid 24fps steady tabletop smartphone framing, clear pouring or side-by-side reaction movement, steady daylight exposure, zero flicker.',
    sceneStructure: [
      '0-3s: Visual curiosity hook setting up the simple two-glass/tabletop test.',
      '3-12s: Show what happens on the "ordinary" side vs the improved side.',
      '12-22s: Connect the visual metaphor directly to the customer daily outcome.',
      '22-30s: Simple try-it-yourself CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Setup del Experimento', durationSec: 2.7, maxWords: 10, showProduct: false, goal: 'Abrir un loop visual que obliga a quedarse hasta el resultado' },
      { role: 'control_side', label: 'Lado Común (Falla)', durationSec: 2.9, maxWords: 10, showProduct: false, goal: 'Mostrar visualmente el residuo, fuga o falla común' },
      { role: 'hero_side', label: 'Lado con Tu Producto', durationSec: 3.0, maxWords: 11, showProduct: true, goal: 'Contraste inmediato y limpio' },
      { role: 'meaning', label: 'Qué Significa Para Ti', durationSec: 2.9, maxWords: 11, showProduct: true, goal: 'Traducir la metáfora al beneficio diario' },
      { role: 'cta', label: 'Pruébalo en Casa', durationSec: 2.8, maxWords: 9, showProduct: true, goal: 'Cierre directo con garantía' },
    ],
    bestFor: ['demo-visual', 'hogar', 'limpieza', 'skincare', 'suplementos'],
  },

  {
    id: 'kitchen_ingredient_educator',
    name: 'Educador en Mesa: Ingrediente Real vs Producto',
    category: 'educational',
    funnelStage: 'MOF',
    scriptFramework: 'Ingredient-Transparency',
    avgCutSeconds: 3.1,
    hasProduct: true,
    recommendedEditingStyle: 'direct_response_dr',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Presentador educativo en mesa comparando ingredientes o materiales reales junto al empaque exacto del producto.',
    targetCpaGoal: 'Ganar confianza técnica en suplementos, skincare, alimentos y hogar',
    hookPattern: 'Muestra el ingrediente real o componente clave en mesa y revela por qué la mayoría compra versiones diluidas.',
    hookTemplates: [
      'Antes de volver a comprar [categoría], voltea la etiqueta y busca esto.',
      'Esto es lo que realmente debería traer tu [categoría]… y casi ninguno trae.',
      'Si tu [producto común] trae este relleno, estás pagando puro empaque.',
    ],
    visualDirection:
      'Bright natural-light kitchen table medium shot of a warm, knowledgeable presenter seated behind fresh raw ingredients or material components arranged neatly beside the exact client product packaging with crisp readable label.',
    motionDirection:
      'Smooth fluid 24fps steady tripod smartphone shot, clear explanatory hand gestures pointing between raw ingredients and the product bottle/box, steady daylight, zero flicker.',
    sceneStructure: [
      '0-3s: Educational hook calling out what to inspect before buying in this category.',
      '3-12s: Compare raw quality ingredients/components vs cheap market shortcuts.',
      '12-22s: Showcase the client product hero with readable packaging and dosage/spec proof.',
      '22-30s: Value summary + guarantee CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Alerta de Etiqueta / Material', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Despertar criterio inteligente del comprador' },
      { role: 'compare', label: 'Relleno Barato vs Activo Real', durationSec: 3.2, maxWords: 12, showProduct: false, goal: 'Enseñar qué descartar y qué buscar' },
      { role: 'reveal', label: 'Empaque + Especificación Real', durationSec: 3.2, maxWords: 11, showProduct: true, goal: 'Mostrar el producto como la opción transparente' },
      { role: 'benefit', label: 'Impacto Real de esa Calidad', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Unir ingrediente/material con el resultado' },
      { role: 'cta', label: 'Valor + Garantía', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Cierre de alta confianza' },
    ],
    bestFor: ['educativo', 'ingredientes', 'suplementos', 'alimentos', 'skincare'],
  },

  {
    id: 'pixar_mascot_battle',
    name: 'Mascota 3D Pixar Superhéroe vs Problema',
    category: 'pattern_interrupt',
    funnelStage: 'TOF',
    scriptFramework: 'Hero-vs-Villain',
    avgCutSeconds: 2.9,
    hasProduct: false,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'pixar_3d',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Personaje 3D estilo Pixar personificando el beneficio en una batalla divertida contra el villano del problema.',
    targetCpaGoal: 'Máximo alcance viral y recordación de marca en públicos amplios',
    hookPattern: 'Abre con un personaje 3D adorable y ultra expresivo enfrentando cara a cara al problema cotidiano.',
    hookTemplates: [
      'Así se ve [problema] arruinando tu día… hasta que llega el refuerzo.',
      'Conoce al villano invisible que te roba [beneficio] todas las mañanas.',
      'Pensó que hoy también te iba a ganar… pero no contaba con [producto].',
    ],
    visualDirection:
      'Stylized 3D Pixar-quality cinema animation featuring an expressive heroic little mascot character confronting a comical personified everyday problem villain in a vibrant miniature world, warm volumetric lighting, rich textures.',
    motionDirection:
      'Smooth fluid 24fps Pixar 3D cinema animation, lively expressive facial acting and dynamic heroic sweep, steady warm lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Eye-catching 3D Pixar mascot hook confronting the relatable villain.',
      '3-12s: Comedic escalation showing how the villain ruins the day.',
      '12-22s: Hero mascot activates the product superpower to restore order.',
      '22-30s: Memorable victory pose and energetic CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Entrada del Villano', durationSec: 2.8, maxWords: 10, showProduct: false, goal: 'Personificar el dolor de forma visualmente inolvidable' },
      { role: 'chaos', label: 'Escalada Cómica', durationSec: 2.9, maxWords: 10, showProduct: false, goal: 'Mostrar cómo arruina el día con humor relatable' },
      { role: 'hero_reveal', label: 'Entra el Producto Héroe', durationSec: 3.0, maxWords: 11, showProduct: true, goal: 'Momento épico donde entra la solución' },
      { role: 'victory', label: 'Orden Restaurado', durationSec: 2.9, maxWords: 10, showProduct: true, goal: 'Payoff visual cálido y memorable' },
      { role: 'cta', label: 'Pose Final + CTA', durationSec: 2.8, maxWords: 9, showProduct: true, goal: 'Cierre energético y claro' },
    ],
    bestFor: ['pixar-3d', 'viral', 'storytelling', 'familia', 'pattern-interrupt'],
  },

  {
    id: 'golden_hour_editorial_hero',
    name: 'Retrato Editorial Golden-Hour Abriendo Producto',
    category: 'ugc_native',
    funnelStage: 'MOF',
    scriptFramework: 'Aspirational-Ritual',
    avgCutSeconds: 3.2,
    hasProduct: true,
    recommendedEditingStyle: 'editorial_minimal',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Estética aspiracional de luz dorada abriendo y usando el producto con elegancia natural y alta percepción de valor.',
    targetCpaGoal: 'Elevar estatus percibido en skincare, moda, fragancias y wellness',
    hookPattern: 'Retrato luminoso en golden hour que frena el scroll por belleza aspiracional y presenta el producto desde el primer segundo.',
    hookTemplates: [
      'El único paso de 30 segundos que realmente cambió mi rutina de mañana.',
      'No necesitaba diez productos, solo cambiar el más importante.',
      'Desde que probé [producto], mi rutina se siente otra cosa por completo.',
    ],
    visualDirection:
      'Aspirational editorial portrait bathed in warm golden-hour window sunlight, stylish relatable creator gently opening and holding the real client product with 100% verbatim label fidelity, soft creamy bokeh, authentic skin glow.',
    motionDirection:
      'Smooth fluid 24fps gentle cinematic handheld glide, graceful product reveal and warm genuine smile toward camera, steady golden-hour exposure, zero flicker.',
    sceneStructure: [
      '0-3s: Golden-hour visual hook unboxing or revealing the hero product.',
      '3-12s: Sensory close-up showing texture, ritual, and effortless daily use.',
      '12-22s: Aspirational lifestyle payoff and subtle social proof.',
      '22-30s: Clean, elevated brand CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Apertura Luz Dorada', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Estética limpia que transmite calidad sin esfuerzo' },
      { role: 'ritual', label: 'Textura y Uso Real', durationSec: 3.2, maxWords: 11, showProduct: true, goal: 'Sensación táctil y simplicidad de uso' },
      { role: 'payoff', label: 'Resultado Aspiracional', durationSec: 3.2, maxWords: 10, showProduct: false, goal: 'Cómo se siente/luce la vida con el producto' },
      { role: 'proof', label: 'Detalle Diferenciador', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Un dato concreto que respalda el precio' },
      { role: 'cta', label: 'Cierre Minimalista', durationSec: 3.0, maxWords: 9, showProduct: true, goal: 'CTA sutil y aspiracional' },
    ],
    bestFor: ['editorial', 'lujo', 'skincare', 'moda', 'perfumeria', 'lifestyle'],
  },

  // =========================================================================
  // 14-24: Essential High-Converting E-Commerce Workhorse Formats
  // =========================================================================
  {
    id: 'ugc_pas_confession',
    name: 'UGC Confesión: Problema → Agitación → Solución',
    category: 'ugc_native',
    funnelStage: 'TOF',
    scriptFramework: 'PAS',
    avgCutSeconds: 2.7,
    hasProduct: true,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'El rey de Meta Ads en e-commerce: creador real hablando a cámara tipo confesión rápida con cortes cada 2.7s.',
    targetCpaGoal: 'Escalar ventas en frío (el formato más consistente de e-com)',
    hookPattern: 'Creador grabándose con celular en casa admitiendo una frustración exacta que el comprador vive diario.',
    hookTemplates: [
      'Ojalá alguien me hubiera dicho esto antes de gastar tanto en [categoría].',
      'Te juro que pensé que [problema] era normal hasta que probé esto.',
      'Si tú también batallas con [problema] todos los días, quédate 20 segundos.',
    ],
    visualDirection:
      'Authentic handheld iPhone selfie UGC of a relatable Mexican creator in a sunlit real home room, casual everyday clothes, direct eye contact, natural daylight, transitioning cleanly to real hands-on product demonstration.',
    motionDirection:
      'Smooth fluid 24fps natural smartphone handheld feel, expressive relatable gesture and quick cut-in to product use, steady natural daylight, zero flicker.',
    sceneStructure: [
      '0-3s: Relatable confession hook naming the exact daily pain.',
      '3-10s: Agitate failed alternatives and hidden frustration.',
      '10-20s: Introduce the product in action + specific mechanism/result.',
      '20-30s: Personal proof + frictionless offer CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Confesión de Dolor', durationSec: 2.6, maxWords: 10, showProduct: false, goal: 'Enganchar con honestidad cruda sin sonar a anuncio' },
      { role: 'agitate', label: 'Lo Que Ya Intenté y Falló', durationSec: 2.8, maxWords: 11, showProduct: false, goal: 'Validar frustraciones pasadas del cliente' },
      { role: 'solution', label: 'Descubrimiento del Producto', durationSec: 2.8, maxWords: 11, showProduct: true, goal: 'Mostrar el producto en mano en uso real' },
      { role: 'proof', label: 'Cambio Concreto', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Resultado específico y medible en el día a día' },
      { role: 'objection', label: 'Por Qué Sí Vale la Pena', durationSec: 2.7, maxWords: 10, showProduct: true, goal: 'Matar duda de precio/instalación/envío' },
      { role: 'cta', label: 'CTA Tipo Amigo', durationSec: 2.7, maxWords: 9, showProduct: true, goal: 'Cierre nativo ("te dejo el link aquí abajo")' },
    ],
    bestFor: ['ecommerce', 'ugc', 'trafico-frio', 'tiktok', 'meta-ads', 'general'],
  },

  {
    id: 'us_vs_them_split',
    name: 'Nosotros vs Alternativa Común (Comparativa)',
    category: 'comparison',
    funnelStage: 'MOF',
    scriptFramework: 'Us-vs-Them',
    avgCutSeconds: 2.6,
    hasProduct: true,
    recommendedEditingStyle: 'split_comparison',
    recommendedVoice: 'latam_vendedor_dr_mx',
    recommendedStyleModule: 'producto_pro',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Contraste visual directo entre el producto genérico que falla y tu producto, atacando 3 diferencias clave.',
    targetCpaGoal: 'Convertir comparadores y retargeting (ROAS alto)',
    hookPattern: 'Abre mostrando el defecto obvio de la opción común del súper/marketplace frente a tu solución en acción.',
    hookTemplates: [
      '¿Sigues usando [alternativa común]? Mira la diferencia en 15 segundos.',
      'Por qué tiré mi [alternativa vieja] el mismo día que llegó [producto].',
      'Mismo precio a largo plazo, resultado completamente opuesto.',
    ],
    visualDirection:
      'Crisp side-by-side editorial comparison tabletop scenes in bright daylight, contrasting a worn generic ordinary alternative with the sleek real client product packaging and clean performance.',
    motionDirection:
      'Smooth fluid 24fps crisp comparative showcase motion, sharp focus shift between ordinary generic failure and clean product superiority, steady lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Direct hook calling out the old generic alternative everyone buys.',
      '3-12s: Point-by-point contrast on 2-3 tangible flaws vs your advantage.',
      '12-22s: Cost-per-use / durability / real benefit math.',
      '22-30s: Risk-free guarantee and direct switch CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Golpe a la Opción Común', durationSec: 2.6, maxWords: 10, showProduct: false, goal: 'Cuestionar lo que el cliente usa hoy' },
      { role: 'diff_1', label: 'Diferencia #1 (Material / Rendimiento)', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Contraste binario fácil de ver' },
      { role: 'diff_2', label: 'Diferencia #2 (Comodidad / Resultado)', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Segundo golpe visual concreto' },
      { role: 'diff_3', label: 'Diferencia #3 (Costo real / Duración)', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Hacer que la opción barata se vea cara' },
      { role: 'cta', label: 'Haz el Cambio + Garantía', durationSec: 2.6, maxWords: 9, showProduct: true, goal: 'CTA directo para cerrar indecisos' },
    ],
    bestFor: ['comparativa', 'retargeting', 'ecommerce', 'hogar', 'gadget', 'suplementos'],
  },

  {
    id: 'three_reasons_listicle',
    name: '3 Razones Por Qué Cambié a Esto (Listicle)',
    category: 'direct_response',
    funnelStage: 'MOF',
    scriptFramework: 'Listicle-3',
    avgCutSeconds: 2.6,
    hasProduct: true,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_explicadora_pro',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Estructura numerada ultra adictiva ("3 razones por las que…") que empuja al espectador a quedarse hasta la #3.',
    targetCpaGoal: 'Alta tasa de finalización y clics calificados en e-commerce',
    hookPattern: 'Promete exactamente 3 razones rápidas y guarda la más fuerte o sorprendente para el punto #3.',
    hookTemplates: [
      '3 razones por las que casi todos cambian a [producto] (la 3 es brutal).',
      'Si estás pensando en comprar [producto], revisa estas 3 cosas primero.',
      '3 motivos por los que [producto] se volvió mi compra favorita del año.',
    ],
    visualDirection:
      'Energetic bright-light UGC lifestyle shots cutting cleanly through three distinct hands-on product proof moments, natural handheld framing, crisp readable product packaging.',
    motionDirection:
      'Smooth fluid 24fps crisp upbeat lifestyle product demonstrations, clean camera push-ins on each numbered proof point, steady bright lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Numbered promise hook teasing Reason #3 for retention.',
      '3-10s: Reason #1 — instant visible benefit or convenience.',
      '10-17s: Reason #2 — surprising detail or quality proof.',
      '17-24s: Reason #3 — strongest emotional/economic payoff.',
      '24-30s: Offer + clear CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Promesa de 3 Razones', durationSec: 2.6, maxWords: 10, showProduct: true, goal: 'Crear expectativa inmediata y abrir loop hasta la #3' },
      { role: 'reason_1', label: 'Razón #1 (Beneficio Rápido)', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Ganancia inmediata fácil de entender' },
      { role: 'reason_2', label: 'Razón #2 (Detalle Técnico / Calidad)', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Prueba tangible que justifica calidad' },
      { role: 'reason_3', label: 'Razón #3 (El Golpe Fuerte)', durationSec: 2.9, maxWords: 11, showProduct: true, goal: 'El beneficio más grande o ahorro real' },
      { role: 'cta', label: 'Oferta + Link Abajo', durationSec: 2.6, maxWords: 9, showProduct: true, goal: 'CTA corto con incentivo claro' },
    ],
    bestFor: ['listicle', 'ecommerce', 'retargeting', 'tiktok', 'meta-ads', 'gadgets'],
  },

  {
    id: 'tiktok_comment_reply',
    name: 'Respuesta a Comentario de TikTok (Globo Nativo + Demo Viva)',
    category: 'social_proof',
    funnelStage: 'BOF',
    scriptFramework: 'Objection-Flip',
    avgCutSeconds: 4.2,
    hasProduct: true,
    nativeYappingMode: true,
    continuousRoomAnchor: true,
    defaultOverlayTypes: ['comment_reply'],
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_juvenil_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_ideogram46',
    tagline: 'Responde en cámara con globo blanco nativo de comentario TikTok mientras aplica o demuestra el producto sin cortes de estudio.',
    targetCpaGoal: 'Disparar ROAS en TikTok/Reels matando la duda exacta con prueba viva 100% orgánica',
    hookPattern: 'Arranca en el segundo 0.5 con globo nativo "Responder al comentario de @usuario" y el creador ya aplicando/probando el producto en su baño o casa real.',
    hookTemplates: [
      'Me preguntan muchísimo si [objeción común]… mírame probándolo ahorita sin filtro.',
      'Para todos los que comentaron que seguro [duda #1], vean cómo se ve en vivo.',
      'Buena pregunta: ¿de verdad sirve para [caso difícil]? Te lo muestro aquí mismo.',
    ],
    visualDirection:
      'Raw unedited vertical iPhone 15 front-camera selfie in a real sunlit home bathroom or lived-in room, SAME person/outfit/room locked across all scenes. For skincare/beauty, actively applying the product in 0.5s while chatting casually to camera; when holding the bottle, keep it casually low near collarbone/chest at a natural tilt (NEVER studio B-roll, NEVER glossy pose, NEVER static end-card).',
    motionDirection:
      'Authentic 24fps raw iPhone front-camera talking-head with natural Mexican Spanish lip-sync (nativeAudio), candid multitasking hand gestures applying or holding the product casually mid-sentence, zero background music, zero flicker.',
    sceneStructure: [
      '0-4.5s: Native TikTok white comment-reply bubble top-left while creator already applies/demos the product candidly mid-sentence.',
      '4.5-9s: Same exact room, blending/testing in real time while dismantling the #1 skepticism.',
      '9-13.5s: Same exact room, casually lifting product low near collarbone/chest at slight tilt while explaining key active/feature.',
      '13.5-18s: Live organic close in the same room touching result / holding product relaxed (zero static end-card).',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Globo Comentario + Demo Viva', durationSec: 4.3, maxWords: 14, showProduct: true, goal: 'Contestar la objeción del globo TikTok mientras usa el producto en vivo' },
      { role: 'demo_proof', label: 'Prueba Real Sin Filtro', durationSec: 4.3, maxWords: 14, showProduct: false, goal: 'Mostrar sensación/resultado inmediato en el mismo lugar sin cortes de estudio' },
      { role: 'mechanism', label: 'Entrada Casual del Envase', durationSec: 4.3, maxWords: 14, showProduct: true, goal: 'Sostener el envase casual al pecho/clavícula mientras explica por qué funciona' },
      { role: 'cta', label: 'Cierre Vivo Nativo', durationSec: 4.3, maxWords: 13, showProduct: true, goal: 'Cerrar en cámara con el producto relajado en mano, cero end-card estático' },
    ],
    bestFor: ['retargeting', 'bof', 'objeciones', 'tiktok', 'skincare', 'ecommerce', 'ugc'],
  },

  {
    id: 'founder_story_bts',
    name: 'Historia del Fundador / Por Qué Lo Creamos',
    category: 'story_drama',
    funnelStage: 'TOF',
    scriptFramework: 'Founder-Why',
    avgCutSeconds: 3.1,
    hasProduct: true,
    recommendedEditingStyle: 'cinematic_story',
    recommendedVoice: 'latam_narrador_pixar',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'El fundador cuenta en primera persona la frustración real que lo llevó a diseñar el producto y los prototipos detrás.',
    targetCpaGoal: 'Construir marca memorable y diferenciar contra clones chinos baratos',
    hookPattern: 'Arranca en taller/oficina real mostrando los intentos fallidos antes de lograr el producto final.',
    hookTemplates: [
      'Gastamos 8 meses en prototipos porque ninguna opción en México aguantaba esto.',
      'Creé [marca] porque estaba harto de comprar [categoría] que se arruina al mes.',
      'Nadie me recomendó lanzar [producto], pero mira por qué no paramos.',
    ],
    visualDirection:
      'Authentic documentary-style founder portrait in a real workshop, studio, or office surrounded by prototypes, sketches, and the finished client product in warm natural window light.',
    motionDirection:
      'Smooth fluid 24fps warm documentary handheld push-in, genuine founder inspecting finished product details, steady practical daylight, zero flicker.',
    sceneStructure: [
      '0-3s: Personal frustration hook showing why the founder started.',
      '3-12s: Behind-the-scenes struggle with prototypes and rejecting cheap shortcuts.',
      '12-22s: Reveal of the finished product + customer reaction.',
      '22-32s: Mission-driven offer and guarantee CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'El Origen Real', durationSec: 3.0, maxWords: 11, showProduct: false, goal: 'Humanizar la marca desde el segundo 1' },
      { role: 'struggle', label: 'Prototipos y Estándar Alto', durationSec: 3.2, maxWords: 11, showProduct: false, goal: 'Demostrar obsesión por calidad vs genéricos' },
      { role: 'reveal', label: 'El Resultado Final', durationSec: 3.2, maxWords: 11, showProduct: true, goal: 'Presentar el producto con orgullo honesto' },
      { role: 'community', label: 'Impacto en Clientes', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'Prueba social real sin presumir' },
      { role: 'cta', label: 'Invitación del Fundador', durationSec: 3.0, maxWords: 10, showProduct: true, goal: 'CTA personal respaldado por garantía' },
    ],
    bestFor: ['marca-propia', 'dtc', 'storytelling', 'premium', 'ecommerce', 'confianza'],
  },

  {
    id: 'before_after_proof',
    name: 'Antes y Después / Demostración de Resultado',
    category: 'product_demo',
    funnelStage: 'MOF',
    scriptFramework: 'Visual-Transformation',
    avgCutSeconds: 2.7,
    hasProduct: true,
    recommendedEditingStyle: 'split_comparison',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Demostración visual clara del estado inicial frustrante vs el resultado limpio usando el producto en tiempo real.',
    targetCpaGoal: 'Conversión directa en productos con transformación visible (hogar, belleza, auto, ropa)',
    hookPattern: 'Muestra el "antes" problemático en primer plano en 0-2s y corta rápido al cambio inmediato.',
    hookTemplates: [
      'Mira cómo estaba esto hace 2 minutos… y cómo quedó sin tallar de más.',
      'No pensé que se fuera a notar desde el primer uso, pero mira esto.',
      'El antes me daba pena enseñarlo; el después lo vale todo.',
    ],
    visualDirection:
      'Authentic well-lit smartphone close-up showing a relatable messy/dull before state transitioning to crisp product application and visibly transformed clean after result in consistent natural daylight.',
    motionDirection:
      'Smooth fluid 24fps clear hands-on demonstration glide revealing the transformation clearly, steady daylight exposure, zero flicker.',
    sceneStructure: [
      '0-3s: Visceral "before" close-up that hooks anyone with the same issue.',
      '3-11s: Effortless application/installation of the hero product.',
      '11-22s: Satisfying "after" reveal + key durability/safety detail.',
      '22-30s: Direct offer and fast-shipping CTA.',
    ],
    beatBlueprint: [
      { role: 'before', label: 'El "Antes" sin Filtro', durationSec: 2.6, maxWords: 10, showProduct: false, goal: 'Impacto visual instantáneo del problema real' },
      { role: 'action', label: 'Aplicación Sin Esfuerzo', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Probar que cualquiera lo usa en segundos' },
      { role: 'after', label: 'El "Después" Satisfactorio', durationSec: 2.9, maxWords: 10, showProduct: true, goal: 'Mostrar el resultado claro y creíble' },
      { role: 'detail', label: 'Por Qué Dura / No Daña', durationSec: 2.7, maxWords: 10, showProduct: true, goal: 'Resolver duda técnica clave' },
      { role: 'cta', label: 'Oferta + CTA Directo', durationSec: 2.6, maxWords: 9, showProduct: true, goal: 'Llamado a probarlo hoy' },
    ],
    bestFor: ['hogar', 'limpieza', 'skincare', 'cabello', 'belleza', 'auto', 'ecommerce'],
  },

  {
    id: 'unboxing_first_reaction',
    name: 'Unboxing + Primera Reacción Genuina',
    category: 'ugc_native',
    funnelStage: 'TOF',
    scriptFramework: 'Unbox-React-Test',
    avgCutSeconds: 2.7,
    hasProduct: true,
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_juvenil_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Apertura real del paquete en mesa o cama con reacción genuina al peso, acabado y primer uso inmediato.',
    targetCpaGoal: 'Aumentar CTR y confianza en compradores primerizos de tienda online',
    hookPattern: 'Abre cortando la caja recién llegada con curiosidad genuina ("Por fin llegó el famoso…").',
    hookTemplates: [
      'Por fin me llegó el famoso [producto] que sale en todos lados… veamos si cumple.',
      'Lo pedí escéptica y desde que abrí la caja entendí el hype.',
      'Acaba de llegar mi pedido de [producto] y lo vamos a probar juntos ahorita.',
    ],
    visualDirection:
      'Candid natural-light home tabletop unboxing shot with relatable young LATAM creator opening shipping parcel, holding up the exact client product packaging with genuine delighted reaction.',
    motionDirection:
      'Smooth fluid 24fps natural handheld unboxing motion, crisp product reveal from box to first hands-on test, steady daylight, zero flicker.',
    sceneStructure: [
      '0-3s: Opening the freshly delivered box with honest curiosity.',
      '3-11s: First impression of packaging, weight, and build quality.',
      '11-21s: Immediate first test + genuine surprise at the result.',
      '21-28s: Honest verdict + where to get it CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Llegó el Paquete', durationSec: 2.6, maxWords: 10, showProduct: true, goal: 'Curiosidad estilo review honesta ("veamos si cumple")' },
      { role: 'first_look', label: 'Primera Impresión Táctil', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Validar acabados y presentación real' },
      { role: 'first_test', label: 'Prueba en Vivo', durationSec: 2.9, maxWords: 10, showProduct: true, goal: 'Mostrarlo funcionando al momento' },
      { role: 'verdict', label: 'Veredicto Honesto', durationSec: 2.7, maxWords: 10, showProduct: true, goal: 'Conclusión creíble sin exagerar' },
      { role: 'cta', label: 'Dónde Pedirlo', durationSec: 2.6, maxWords: 9, showProduct: true, goal: 'CTA relajado con oferta' },
    ],
    bestFor: ['unboxing', 'tiktok-shop', 'ugc', 'regalos', 'gadgets', 'moda', 'ecommerce'],
  },

  {
    id: 'street_vox_pop_test',
    name: 'Entrevista Callejera / Prueba en Vivo (Vox Pop)',
    category: 'social_proof',
    funnelStage: 'TOF',
    scriptFramework: 'Street-Challenge',
    avgCutSeconds: 2.5,
    hasProduct: true,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_ugc_juvenil_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Formato viral de micrófono en mano en la calle preguntando a desconocidos y captando reacciones espontáneas.',
    targetCpaGoal: 'Viralidad orgánica y prueba social instantánea en audiencias masivas',
    hookPattern: 'Entrevistador con mini micrófono en calle transitada lanzando una pregunta directa o reto a un desconocido.',
    hookTemplates: [
      'Salimos a la calle a preguntar cuánto pagan por [categoría]… nadie creyó esto.',
      '¿Cuánto crees que cuesta esto? Si adivinas te lo llevas gratis.',
      'Le dimos a probar [producto] a desconocidos sin decirles la marca.',
    ],
    visualDirection:
      'Dynamic handheld street interview in a lively sunny Mexican urban plaza, host holding a compact wireless lavalier mic interviewing expressive everyday passersby reacting to the real client product.',
    motionDirection:
      'Smooth fluid 24fps energetic street documentary handheld camera, lively reactions between interviewer and interviewee holding product, steady outdoor daylight, zero flicker.',
    sceneStructure: [
      '0-3s: Fast street hook question or blind-test challenge.',
      '3-11s: Funny/relatable answers exposing the common problem.',
      '11-21s: Passing the product to test + authentic surprised reaction.',
      '21-28s: Price/value reveal + punchy CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Reto en la Calle', durationSec: 2.4, maxWords: 9, showProduct: false, goal: 'Energía alta y curiosidad inmediata' },
      { role: 'answers', label: 'Respuestas Reales', durationSec: 2.6, maxWords: 10, showProduct: false, goal: 'Reflejar el problema desde gente común' },
      { role: 'live_test', label: 'Prueba y Reacción', durationSec: 2.7, maxWords: 10, showProduct: true, goal: 'Momento genuino de sorpresa con el producto' },
      { role: 'reveal', label: 'Dato Clave / Valor', durationSec: 2.6, maxWords: 10, showProduct: true, goal: 'Conectar la reacción con el beneficio' },
      { role: 'cta', label: 'Remate Rápido', durationSec: 2.5, maxWords: 9, showProduct: true, goal: 'CTA ágil estilo TikTok' },
    ],
    bestFor: ['viral', 'street-interview', 'bebidas', 'snacks', 'moda', 'perfumes', 'gadgets'],
  },

  {
    id: 'myth_buster_contrarian',
    name: 'Rompe-Mitos ("Deja de hacer X antes de ver esto")',
    category: 'direct_response',
    funnelStage: 'TOF',
    scriptFramework: 'Contrarian-Reframe',
    avgCutSeconds: 2.8,
    hasProduct: true,
    recommendedEditingStyle: 'direct_response_dr',
    recommendedVoice: 'latam_vendedor_dr_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Detiene el scroll atacando una creencia popular equivocada y reencuadrando la causa real del problema.',
    targetCpaGoal: 'Capturar tráfico frío saturado de anuncios iguales',
    hookPattern: 'Afirmación contraria tajante en los primeros 2 segundos que desafía lo que todos creen en el nicho.',
    hookTemplates: [
      'Deja de comprar [opción común] si quieres arreglar [problema] de verdad.',
      'El problema nunca fue tu [cosa], es que nadie te dijo esto.',
      'Unpopular opinion: [mito popular] es lo que te hace perder dinero.',
    ],
    visualDirection:
      'Sharp high-clarity smartphone direct-to-camera shot of a confident presenter calling out a common mistake, followed by clean visual close-ups proving the smarter mechanism with the real product.',
    motionDirection:
      'Smooth fluid 24fps crisp direct-response framing with assertive hand gestures and clean cut to product mechanism close-up, steady bright lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Bold contrarian hook stopping viewers mid-scroll.',
      '3-11s: Expose why the popular belief backfires.',
      '11-21s: Present the smarter principle + product as proof.',
      '21-30s: Summary + strong direct-response CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Golpe Contrarian', durationSec: 2.7, maxWords: 10, showProduct: false, goal: 'Romper el piloto automático del feed con tensión' },
      { role: 'debunk', label: 'Por Qué el Mito Falla', durationSec: 2.9, maxWords: 11, showProduct: false, goal: 'Dar un argumento lógico inmediato' },
      { role: 'reframe', label: 'El Nuevo Enfoque + Producto', durationSec: 3.0, maxWords: 11, showProduct: true, goal: 'Posicionar tu producto en una categoría propia' },
      { role: 'proof', label: 'Evidencia Rápida', durationSec: 2.8, maxWords: 10, showProduct: true, goal: 'Dato o demostración concreta' },
      { role: 'cta', label: 'CTA Directo', durationSec: 2.8, maxWords: 9, showProduct: true, goal: 'Cierre firme y claro' },
    ],
    bestFor: ['direct-response', 'suplementos', 'skincare', 'hogar', 'fitness', 'ecommerce'],
  },

  {
    id: 'green_screen_reaction',
    name: 'Reacción Pantalla Verde sobre Dato / Noticia',
    category: 'direct_response',
    funnelStage: 'TOF',
    scriptFramework: 'News-Hook-Pivot',
    avgCutSeconds: 2.8,
    hasProduct: true,
    recommendedEditingStyle: 'hormozi_bold',
    recommendedVoice: 'latam_explicadora_pro',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_h3_image',
    tagline: 'Creador comentando un dato real, estudio o tendencia viral del nicho y conectándolo con tu solución en 25s.',
    targetCpaGoal: 'Bajar CPM con estética 100% editorial/informativa nativa de TikTok',
    hookPattern: 'Creador en primer plano reaccionando a un hallazgo llamativo o estadística cotidiana que afecta al espectador.',
    hookTemplates: [
      'Acaban de publicar este dato sobre [tema] y explica demasiado…',
      '¿Sabías que 8 de cada 10 casas en México tienen este problema oculto?',
      'Todo el mundo está hablando de esto esta semana y con razón.',
    ],
    visualDirection:
      'Authentic TikTok creator commentary portrait in clean daylight framing with expressive reaction gestures, cutting cleanly into contextual visual evidence and crisp real product showcase.',
    motionDirection:
      'Smooth fluid 24fps crisp creator commentary framing transitioning cleanly to real product close-up, steady natural light, zero flicker.',
    sceneStructure: [
      '0-3s: Timely news/data hook sparking immediate curiosity.',
      '3-12s: Translate the finding into everyday impact for the viewer.',
      '12-21s: Show how the product directly solves that exact finding.',
      '21-28s: Quick takeaway + link CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Dato / Tendencia Real', durationSec: 2.7, maxWords: 10, showProduct: false, goal: 'Anclar credibilidad con dato verificable o tendencia' },
      { role: 'impact', label: 'Cómo Te Afecta Hoy', durationSec: 2.9, maxWords: 11, showProduct: false, goal: 'Hacer personal la noticia' },
      { role: 'pivot', label: 'La Solución Práctica', durationSec: 2.9, maxWords: 11, showProduct: true, goal: 'Conectar directo con el producto real' },
      { role: 'cta', label: 'Resumen + Link', durationSec: 2.7, maxWords: 9, showProduct: true, goal: 'Cierre informativo y natural' },
    ],
    bestFor: ['informativo', 'salud', 'hogar', 'agua', 'tecnologia', 'finanzas', 'ecommerce'],
  },

  {
    id: 'asmr_sensory_macro',
    name: 'ASMR Sensorial Macro (Textura, Sonido y Ritual)',
    category: 'product_demo',
    funnelStage: 'TOF',
    scriptFramework: 'Sensory-Hypnotic',
    avgCutSeconds: 2.6,
    hasProduct: true,
    recommendedEditingStyle: 'editorial_minimal',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'producto_pro',
    recommendedImageEngine: 'nano_banana',
    tagline: 'Planos macro hipnóticos de texturas, agua, espuma, clics o vapor que venden la sensación física antes que las palabras.',
    targetCpaGoal: 'Retención visual altísima en skincare, bebidas, hogar, café y diseño',
    hookPattern: 'Arranca en macro extremo con una textura, chorro o clic irresistible en los primeros 1.5 segundos.',
    hookTemplates: [
      'Escucha esto y dime si no se te antoja cambiar tu rutina hoy.',
      'Tres segundos para enamorarte de cómo se siente [producto].',
      'A veces el lujo no es pagar más, es sentir esto todos los días.',
    ],
    visualDirection:
      'Ultra-crisp 9:16 macro tabletop cinematography capturing tactile textures, droplets, silky cream, chrome gleam, or warm steam around the real client product packaging with soft studio rim light.',
    motionDirection:
      'Smooth fluid 24fps silky macro slow-glide motion emphasizing rich tactile physics, water droplets or texture spread, steady studio lighting, zero flicker.',
    sceneStructure: [
      '0-3s: Hypnotic macro sensory hook that stops the thumb immediately.',
      '3-12s: Sequence of 3 tactile micro-moments showcasing build & feel.',
      '12-21s: Everyday ritual moment showing effortless pleasure.',
      '21-28s: Clean hero packshot + understated CTA.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Macro Hipnótico', durationSec: 2.5, maxWords: 8, showProduct: true, goal: 'Dejar que la textura y el ritmo frenen el scroll' },
      { role: 'texture_1', label: 'Sensación #1', durationSec: 2.6, maxWords: 9, showProduct: true, goal: 'Describir lo físico con palabras sensoriales cortas' },
      { role: 'texture_2', label: 'Sensación #2 / Uso', durationSec: 2.7, maxWords: 9, showProduct: true, goal: 'Mostrar facilidad y placer en uso' },
      { role: 'payoff', label: 'Ritual Diario', durationSec: 2.7, maxWords: 9, showProduct: true, goal: 'Conectar sensación con beneficio real' },
      { role: 'cta', label: 'Hero Packshot + CTA', durationSec: 2.6, maxWords: 8, showProduct: true, goal: 'Cierre limpio y aspiracional' },
    ],
    bestFor: ['asmr', 'skincare', 'cafe', 'bebidas', 'hogar', 'perfumes', 'regalos'],
  },

  // =========================================================================
  // 25-26: Kalodata Top-Selling Native Yapping Formats (Live-Validated)
  // =========================================================================
  {
    id: 'car_confession_ugc',
    name: 'Confesión en el Coche + Mini-Mic + AI Overview',
    category: 'ugc_native',
    funnelStage: 'TOF',
    scriptFramework: 'Delayed-Reveal-Yapping',
    avgCutSeconds: 4.3,
    hasProduct: true,
    nativeYappingMode: true,
    continuousRoomAnchor: true,
    defaultOverlayTypes: ['pip_photo', 'google_ai_overview'],
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_ugc_chica_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_ideogram46',
    tagline: 'Yapping ultra-orgánico desde el asiento del conductor con mini-mic en el cuello, tarjeta Google AI Overview y entrada casual del producto al pecho.',
    targetCpaGoal: 'Máxima credibilidad orgánica en tráfico frío sin parecer anuncio ($803K cluster Kalodata)',
    hookPattern: 'Arranca en el coche SIN producto atacando un síntoma real (opcional PiP de síntoma) y mete tarjeta Google "AI Overview" antes de subir el envase casualmente al pecho.',
    hookTemplates: [
      'Neta, si te despiertas a las tres de la mañana con la mente a mil, no es estrés normal.',
      'Nadie me advirtió que [síntoma diario] venía de esto… y yo culpando a otra cosa.',
      'Escúchame si ya gastaste en mil [categoría] y sigues exactamente igual.',
    ],
    visualDirection:
      'Authentic raw unedited vertical iPhone 15 front-camera selfie inside a parked car driver seat with natural overcast windshield daylight, tiny round matte-black magnetic wireless lavalier mic clipped on collar, steering wheel rim barely visible at bottom. SAME person, sweatshirt, and car interior locked across all scenes. ZERO product in S01-S02; in S03-S04 hold product casually low near chest at a slight natural tilt while gesturing mid-sentence (NEVER studio lighting, NEVER commercial pose, NEVER static end-card).',
    motionDirection:
      'Authentic 24fps raw iPhone front-camera car-rant talking-head with natural Mexican Spanish lip-sync (nativeAudio), candid hand gestures mid-sentence, zero background music, zero flicker.',
    sceneStructure: [
      '0-4.5s: Raw car-rant symptom hook with ZERO product (optional rounded symptom PiP top-left).',
      '4.5-9s: Same car interior, explaining root mechanism while authentic Google "AI Overview" card with light-blue highlight pops in cleanly above captions.',
      '9-13.5s: Same car interior, casually lifting real product bottle low near chest at slight relaxed tilt while gesturing with the other hand mid-sentence.',
      '13.5-18s: Genuine relaxed close in the car holding product low near chest and subtly gesturing downward (zero static end-card).',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Hook Síntoma en el Coche (Sin Producto)', durationSec: 4.3, maxWords: 14, showProduct: false, goal: 'Frenar scroll atacando síntoma exacto sin mostrar envase todavía' },
      { role: 'mechanism', label: 'Causa Real + Tarjeta AI Overview', durationSec: 4.3, maxWords: 14, showProduct: false, goal: 'Explicar mecanismo respaldado por tarjeta Google AI Overview' },
      { role: 'turn', label: 'Entrada Orgánica al Pecho', durationSec: 4.3, maxWords: 14, showProduct: true, goal: 'Subir el envase casualmente al pecho inclinado mientras sigue hablando' },
      { role: 'cta', label: 'Cierre Vivo en el Auto', durationSec: 4.3, maxWords: 13, showProduct: true, goal: 'Recomendación relajada señalando abajo, cero end-card' },
    ],
    bestFor: ['suplementos', 'salud', 'bienestar', 'skincare', 'ugc', 'tiktok', 'meta-ads'],
  },

  {
    id: 'medical_uniform_authority',
    name: 'Experto en Scrubs + Banner Rojo + AI Overview',
    category: 'authority',
    funnelStage: 'TOF',
    scriptFramework: 'Clinical-Authority-Yapping',
    avgCutSeconds: 4.3,
    hasProduct: true,
    nativeYappingMode: true,
    continuousRoomAnchor: true,
    defaultOverlayTypes: ['red_pill_hook', 'google_ai_overview', 'red_arrow'],
    recommendedEditingStyle: 'tiktok_ugc_clean',
    recommendedVoice: 'latam_especialista_mx',
    recommendedStyleModule: 'ugc_realista',
    recommendedImageEngine: 'modal_ideogram46',
    tagline: 'Especialista con uniforme clínico (scrubs) en luz de día real, banner rojo nativo TikTok, tarjeta AI Overview y producto al pecho sin pose comercial.',
    targetCpaGoal: 'Autoridad instantánea con el GMV promedio #1 de Kalodata ($145K/video) en salud y suplementos',
    hookPattern: 'Abre en scrubs azules con luz de día real + banner rojo nativo "Lo que nadie te dice de..." (SIN producto) y sube el frasco al pecho al 50% del video.',
    hookTemplates: [
      'Lo que nadie te dice es que [síntoma común] diario no es normal, es [causa real].',
      'Como profesional de salud, deja de gastar en [categoría] si no revisas esto primero.',
      'Tres señales de que tu cuerpo te está pidiendo [ingrediente] y nadie te lo explica.',
    ],
    visualDirection:
      'Authentic raw unedited vertical iPhone 15 front-camera selfie of a trustworthy Mexican healthcare professional wearing royal-blue medical scrubs in a bright natural-daylight home living room (NOT a dark studio). SAME person, scrubs, and bright room locked across all scenes. ZERO product in S01-S02; in S03-S04 hold product casually at mid-chest height in one hand while gesturing conversationally with the other hand (NEVER static end-card).',
    motionDirection:
      'Authentic 24fps raw iPhone front-camera health-educator talking-head with calm trustworthy Mexican Spanish lip-sync (nativeAudio), natural open-hand explanatory gestures, zero background music, zero flicker.',
    sceneStructure: [
      '0-4.5s: Bright daylight scrubs authority hook with native TikTok red pill banner ("Lo que nadie te dice...") and ZERO product.',
      '4.5-9s: Same room, explaining why generic options fail while authentic Google "AI Overview" card appears cleanly above captions.',
      '9-13.5s: Same room, casually bringing real product bottle to chest height in right hand while gesturing with left hand.',
      '13.5-18s: Reassuring live close holding product casually at chest while pointing gently downward with animated red arrow.',
    ],
    beatBlueprint: [
      { role: 'hook', label: 'Alerta en Scrubs + Banner Rojo', durationSec: 4.3, maxWords: 14, showProduct: false, goal: 'Autoridad diurna inmediata sin mostrar envase aún' },
      { role: 'mechanism', label: 'Por Qué Fallan Otros + AI Overview', durationSec: 4.3, maxWords: 14, showProduct: false, goal: 'Respaldar el mecanismo clínico con tarjeta Google AI Overview' },
      { role: 'turn', label: 'Recomendación con Frasco al Pecho', durationSec: 4.3, maxWords: 14, showProduct: true, goal: 'Mostrar producto casual al pecho mientras gesticula con la otra mano' },
      { role: 'cta', label: 'Dosis + Señal Abajo', durationSec: 4.3, maxWords: 13, showProduct: true, goal: 'Cierre tranquilo señalando abajo con flecha roja nativa' },
    ],
    bestFor: ['suplementos', 'salud', 'skincare', 'bienestar', 'nutricion', 'autoridad', 'tiktok'],
  },
];

function deepFreezeFormat(fmt) {
  return Object.freeze({
    ...fmt,
    hookTemplates: Object.freeze([...(fmt.hookTemplates || [])]),
    sceneStructure: Object.freeze([...(fmt.sceneStructure || [])]),
    beatBlueprint: Object.freeze((fmt.beatBlueprint || []).map((b) => Object.freeze({ ...b }))),
    bestFor: Object.freeze([...(fmt.bestFor || [])]),
    ...(fmt.defaultOverlayTypes ? { defaultOverlayTypes: Object.freeze([...fmt.defaultOverlayTypes]) } : {}),
  });
}

export const AD_FORMATS = Object.freeze(RAW_AD_FORMATS.map(deepFreezeFormat));

const AD_FORMAT_BY_ID = new Map(AD_FORMATS.map((fmt) => [fmt.id, fmt]));

export const AD_FORMAT_IDS = Object.freeze(AD_FORMATS.map((fmt) => fmt.id));

export const AD_FORMAT_CATEGORIES = Object.freeze([
  ...new Set(AD_FORMATS.map((fmt) => fmt.category)),
]);

export const AD_FORMAT_FUNNEL_STAGES = Object.freeze(['TOF', 'MOF', 'BOF']);

export const AD_FORMAT_CATEGORY_LABELS = Object.freeze({
  ugc_native: 'UGC Nativo',
  direct_response: 'Respuesta Directa',
  comparison: 'Comparativa',
  product_demo: 'Demo Producto',
  social_proof: 'Prueba Social',
  pattern_interrupt: 'Pattern Interrupt',
  story_drama: 'Storytelling',
  educational: 'Educativo',
  authority: 'Autoridad',
});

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
 * List proven e-commerce ad formats filtered by optional `category`, `hasProduct`,
 * `funnelStage` (`TOF`|`MOF`|`BOF`), and/or free-text `search`.
 */
export function listAdFormats({ category, hasProduct, funnelStage, search } = {}) {
  const cat = normalizeFilterString(category);
  const useCategory = Boolean(cat && cat !== 'all');
  const stage = String(funnelStage || '').trim().toUpperCase();
  const useStage = Boolean(stage && stage !== 'ALL');
  const q = normalizeFilterString(search);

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
    if (useStage && fmt.funnelStage !== stage) return false;
    if (productFilter !== null && fmt.hasProduct !== productFilter) return false;
    if (q) {
      const hay = [
        fmt.id,
        fmt.name,
        fmt.tagline,
        fmt.scriptFramework,
        fmt.targetCpaGoal,
        ...(fmt.bestFor || []),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Build a concrete beat-by-beat script directive from an E-com Format Blueprint
 * scaled cleanly to `targetSeconds` (e.g. 25s, 35s, 60s).
 */
export function buildFormatScriptDirective(formatOrId, { targetSeconds = 45 } = {}) {
  const fmt = typeof formatOrId === 'string' ? getAdFormatById(formatOrId) : formatOrId;
  if (!fmt) return '';
  const pace = Number(fmt.avgCutSeconds || 2.9);
  const targetScenes = Math.max(5, Math.min(18, Math.round(Number(targetSeconds || 45) / pace)));
  const beats = (fmt.beatBlueprint || [])
    .map(
      (b, idx) =>
        `  ${idx + 1}. [${b.role.toUpperCase()} — ${b.label}] (~${b.durationSec}s, máx ${b.maxWords} palabras, producto=${b.showProduct ? 'SÍ' : 'NO'}): ${b.goal}`,
    )
    .join('\n');
  const hooks = (fmt.hookTemplates || []).map((h) => `  - ${h}`).join('\n');
  return [
    `FORMATO E-COMMERCE SELECCIONADO: ${fmt.name} (${fmt.id})`,
    `- Framework de copy: ${fmt.scriptFramework} | Etapa embudo: ${fmt.funnelStage} | Ritmo óptimo: ~${pace}s por corte (~${targetScenes} escenas para ${targetSeconds}s).`,
    `- Objetivo de conversión: ${fmt.targetCpaGoal}`,
    `- Patrón de Hook ganador: ${fmt.hookPattern}`,
    hooks ? `- Ejemplos de estructura de Hook (ADÁPTALOS al producto real, no los copies literal):\n${hooks}` : '',
    beats ? `- Arquitectura narrativa obligatoria (expande/ajusta los bloques centrales para llenar ~${targetSeconds}s manteniendo cortes ágiles):\n${beats}` : '',
    `- Dirección visual base: ${fmt.visualDirection}`,
  ]
    .filter(Boolean)
    .join('\n');
}
