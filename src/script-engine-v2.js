/**
 * CreativeRush AI — Motor de Guiones v2 (2-Stage Creative Director + Hook Lab + Quality Gate).
 *
 * Solves the #1 creative quality problem in AI video ads: generic "radio-ad" scripts.
 *
 * Architecture:
 *  1. Stage 1 (Senior LATAM Direct-Response Copywriter):
 *     Writes ONLY the spoken script + 3 distinct Hook Lab angles (`curiosity_gap`,
 *     `pain_contrarian`, `direct_proof`) following the chosen E-com Format Blueprint
 *     (`src/ad-formats.js`) and/or Concept Playbook (`src/concept-playbooks.js`).
 *  2. Deterministic Quality Gate (`scoreScriptQuality`):
 *     Scores every script 0–100 checking hook punch, banned radio-ad clichés,
 *     cut-by-cut spoken word budget (~2.5–3.4s/cut), product reveal cadence, and
 *     native Reels/TikTok CTA. If score < 80, runs a focused anti-cliché polish pass.
 *  3. Stage 2 (Director of Photography & Storyboard):
 *     Converts the approved spoken beats into crisp English single-frame 9:16
 *     `imagePrompt` + `motionPrompt` with full playbook guards (`enforcePlaybookPromptGuards`).
 *  4. Deterministic Blueprint Fallback (`buildBlueprintTemplateScript`):
 *     Produces an editable, format-faithful beat outline + 3 hook templates if external
 *     LLM keys are temporarily unavailable — transparently tagged `source: 'blueprint_template'`.
 *
 * Pure JS, zero Node built-ins (100% Cloudflare Workers compatible).
 */

import { buildFormatScriptDirective, getAdFormatById } from './ad-formats.js';
import {
  buildScriptSystemPrompt,
  enforcePlaybookPromptGuards,
  getConceptPlaybook,
} from './concept-playbooks.js';
import {
  BLUEPRINT_VERSION,
  buildReferenceBlueprint,
  toScriptEngineDirective,
  toStoryboardDirectorDirective,
} from './reference-blueprint.js';

export const BANNED_CLICHE_PATTERNS = Object.freeze([
  { id: 'solucion_integral', re: /\bsoluci[oó]n\s+integral\b/i, label: '"solución integral"' },
  { id: 'revolucionario', re: /\brevolucionari[oa]s?\b/i, label: '"revolucionario"' },
  { id: 'innovador', re: /\binnovador(?:a|es)?\b/i, label: '"innovador"' },
  { id: 'transforma_tu_vida', re: /\btransforma(?:r[aá])?\s+tu\s+vida\b/i, label: '"transforma tu vida"' },
  { id: 'no_esperes_mas', re: /\bno\s+esperes\s+m[aá]s\b/i, label: '"no esperes más"' },
  { id: 'pide_hoy', re: /\bpide\s+(?:el|la)\s+tuy[oa]\s+hoy(?:\s+mismo)?\b/i, label: '"pide el tuyo hoy"' },
  { id: 'alta_calidad', re: /\b(?:la\s+m[aá]s\s+)?alta\s+calidad\b/i, label: '"alta calidad"' },
  { id: 'descubre_el_poder', re: /\bdescubre\s+el\s+poder\b/i, label: '"descubre el poder"' },
  { id: 'spelled_domain', re: /\b(?:punto\s+(?:com|eme\s+equis|mx|net|org)|www\.)\b/i, label: 'dominio deletreado en voz alta' },
  { id: 'generic_greeting', re: /^(?:hola\s+(?:amigos|a\s+todos|chicos)|bienvenidos|hoy\s+te\s+(?:quiero|vengo\s+a)\s+presentar|en\s+este\s+video)/i, label: 'saludo genérico de comercial' },
]);

export const HOOK_ANGLE_META = Object.freeze([
  Object.freeze({
    id: 'curiosity_gap',
    label: 'Curiosity Gap',
    description: 'Pregunta o bucle abierto que obliga a quedarse a ver el giro.',
  }),
  Object.freeze({
    id: 'pain_contrarian',
    label: 'Dolor / Contrarian',
    description: 'Ataca una frustración exacta o rompe un mito popular del nicho.',
  }),
  Object.freeze({
    id: 'direct_proof',
    label: 'Prueba Directa',
    description: 'Abre con resultado visible, experimento o demostración inmediata.',
  }),
]);

export function countSpokenWords(text) {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).filter(Boolean).length;
}

/**
 * Deterministic direct-response script quality scorer (0–100).
 * Evaluates hook punch, absence of radio clichés, cut-by-cut spoken rhythm,
 * product presence, and native social CTA.
 */
export function scoreScriptQuality(
  scenes = [],
  { targetSeconds = 45, formatId = null, styleModule = null } = {},
) {
  const list = Array.isArray(scenes) ? scenes.filter((s) => String(s?.text || '').trim().length > 0) : [];
  const format = formatId ? getAdFormatById(formatId) : null;
  const issues = [];
  const strengths = [];
  let score = 100;

  if (list.length < 3) {
    return {
      score: 20,
      grade: 'D',
      passed: false,
      sceneCount: list.length,
      avgWordsPerScene: 0,
      estimatedSeconds: 0,
      issues: [{ code: 'TOO_FEW_SCENES', sceneIndex: 0, severity: 'high', message: 'El guion necesita al menos 3 escenas con cortes ágiles.' }],
      strengths: [],
    };
  }

  let totalWords = 0;
  let clicheHits = 0;
  let longSceneCount = 0;
  let productSceneCount = 0;

  list.forEach((sc, idx) => {
    const text = String(sc.text || '').trim();
    const words = countSpokenWords(text);
    totalWords += words;
    if (sc.isProduct) productSceneCount += 1;

    for (const pat of BANNED_CLICHE_PATTERNS) {
      if (pat.re.test(text)) {
        clicheHits += 1;
        score -= pat.id === 'generic_greeting' && idx === 0 ? 18 : 12;
        issues.push({
          code: 'BANNED_CLICHE',
          sceneIndex: idx + 1,
          severity: 'high',
          message: `Escena ${idx + 1} usa frase de comercial genérico (${pat.label}).`,
        });
      }
    }

    if (idx === 0) {
      if (words > 14) {
        score -= 12;
        issues.push({
          code: 'HOOK_TOO_LONG',
          sceneIndex: 1,
          severity: 'high',
          message: `El hook tiene ${words} palabras (ideal: 6–12 palabras para frenar el scroll en <3s).`,
        });
      } else if (words >= 5 && words <= 12) {
        strengths.push('Hook corto y directo (<3s para frenar el scroll).');
      }
    } else if (words > 16) {
      longSceneCount += 1;
      score -= 8;
      issues.push({
        code: 'SCENE_WALL_OF_TEXT',
        sceneIndex: idx + 1,
        severity: 'medium',
        message: `Escena ${idx + 1} tiene ${words} palabras (~${(words / 2.65).toFixed(1)}s); conviene dividirla para mantener ritmo rápido.`,
      });
    } else if (words < 3) {
      score -= 4;
      issues.push({
        code: 'SCENE_TOO_SHORT',
        sceneIndex: idx + 1,
        severity: 'low',
        message: `Escena ${idx + 1} es demasiado corta (${words} palabras).`,
      });
    }
  });

  const avgWordsPerScene = Math.round((totalWords / list.length) * 10) / 10;
  // Natural energetic LATAM Reels/TikTok narration runs ~2.65 words/sec
  const estimatedSeconds = Math.round((totalWords / 2.65) * 10) / 10;
  const target = Math.max(15, Number(targetSeconds || 45));
  const durationRatio = estimatedSeconds / target;

  if (durationRatio < 0.55) {
    score -= 10;
    issues.push({
      code: 'DURATION_TOO_SHORT',
      sceneIndex: 0,
      severity: 'medium',
      message: `Duración estimada (~${Math.round(estimatedSeconds)}s) muy por debajo del objetivo (${target}s).`,
    });
  } else if (durationRatio > 1.45) {
    score -= 10;
    issues.push({
      code: 'DURATION_TOO_LONG',
      sceneIndex: 0,
      severity: 'medium',
      message: `Duración estimada (~${Math.round(estimatedSeconds)}s) excede el objetivo (${target}s).`,
    });
  } else {
    strengths.push(`Ritmo alineado al objetivo (~${Math.round(estimatedSeconds)}s en ${list.length} cortes).`);
  }

  if (productSceneCount === 0 && (!format || format.hasProduct)) {
    score -= 8;
    issues.push({
      code: 'NO_PRODUCT_SCENE',
      sceneIndex: 0,
      severity: 'medium',
      message: 'Ninguna escena marca el producto real (isProduct=true).',
    });
  } else if (productSceneCount >= 1) {
    strengths.push(`Producto integrado en ${productSceneCount} ${productSceneCount === 1 ? 'escena clave' : 'escenas clave'}.`);
  }

  if (clicheHits === 0) {
    strengths.push('Cero clichés de comercial de radio/TV.');
  }
  if (longSceneCount === 0 && avgWordsPerScene <= 12.5) {
    strengths.push(`Cortes rápidos y hablados (~${avgWordsPerScene} palabras/corte).`);
  }

  // Check curiosity-gap style formats don't prematurely dump product in scene 1 when blueprint prefers reveal later
  if (
    format?.beatBlueprint?.[0]?.showProduct === false &&
    list[0]?.isProduct === true &&
    styleModule !== 'producto_pro'
  ) {
    score -= 4;
    issues.push({
      code: 'EARLY_PRODUCT_SPOIL',
      sceneIndex: 1,
      severity: 'low',
      message: 'Este formato retiene mejor si la escena 1 abre con tensión/curiosidad antes de mostrar el empaque.',
    });
  }

  const finalScore = Math.max(0, Math.min(100, Math.round(score)));
  const grade = finalScore >= 88 ? 'A' : finalScore >= 76 ? 'B' : finalScore >= 60 ? 'C' : 'D';
  return {
    score: finalScore,
    grade,
    passed: finalScore >= 78 && clicheHits === 0,
    sceneCount: list.length,
    avgWordsPerScene,
    estimatedSeconds,
    issues,
    strengths,
  };
}

/**
 * Compute optimal scene count given target duration and optional format or reference pace.
 */
export function resolveTargetSceneCount({ targetSeconds = 45, formatId = null, referenceBlueprint = null } = {}) {
  const fmt = formatId ? getAdFormatById(formatId) : null;
  const refPace = Number(referenceBlueprint?.pacingDNA?.avgShotSeconds || referenceBlueprint?.pacing?.avgShotSeconds || 0);
  const pace = refPace >= 1.0 && refPace <= 8.0 ? refPace : Number(fmt?.avgCutSeconds || 2.95);
  const secs = Math.max(15, Math.min(180, Number(targetSeconds || 45)));
  return Math.max(5, Math.min(20, Math.round(secs / pace)));
}

/**
 * Stage 1 System Prompt: Dedicated Senior LATAM E-commerce Copywriter.
 * Focuses 100% on spoken persuasion, retention micro-loops, and 3 Hook Lab variants
 * (WITHOUT diluting LLM attention with English image-prompt syntax).
 */
export function buildCopywriterSystemPrompt({
  styleModule = 'ugc_realista',
  formatId = null,
  targetSeconds = 45,
  referenceBlueprint = null,
} = {}) {
  const normalizedBp =
    referenceBlueprint && typeof referenceBlueprint === 'object'
      ? referenceBlueprint.version === BLUEPRINT_VERSION
        ? referenceBlueprint
        : buildReferenceBlueprint(referenceBlueprint)
      : null;
  const effectiveFormatId = formatId || normalizedBp?.scriptDNA?.matchedFormatId || null;
  const fmt = effectiveFormatId ? getAdFormatById(effectiveFormatId) : null;
  const playbook = getConceptPlaybook(styleModule);
  const sceneCount = resolveTargetSceneCount({
    targetSeconds,
    formatId: effectiveFormatId,
    referenceBlueprint: normalizedBp,
  });
  const pace = Number(normalizedBp?.pacingDNA?.avgShotSeconds || fmt?.avgCutSeconds || 2.95);
  const wordHint =
    normalizedBp?.pacingDNA?.wordsPerShot && normalizedBp.pacingDNA.wordsPerShot > 0
      ? ` (~${normalizedBp.pacingDNA.wordsPerShot} palabras por corte según el WPM de la referencia)`
      : '';

  const lines = [
    'Eres el mejor copywriter de respuesta directa de e-commerce y Reels/TikTok en México y LATAM.',
    'Tu ÚNICA obsesión en este paso es escribir un GUION HABLADO adictivo, humano, visual y persuasivo que suene 100% a creador real o mini-documental viral — JAMÁS a locutor de radio ni folleto corporativo.',
    '',
    'REGLAS INQUEBRANTABLES DE COPY:',
    `1. RITMO VIRAL REAL: escribe EXACTAMENTE ${sceneCount} cortes (~${pace}s por corte para ~${targetSeconds}s totales). Cada corte debe tener entre 6 y 12 palabras habladas (máximo absoluto 14)${wordHint}. Si una idea es larga, divídela en dos cortes consecutivos con tensión.`,
    '2. HOOK LETAL (Escena 1, 0–3 s): frena el scroll al instante con pregunta de curiosity-gap, verdad contrarian, confesión cruda o prueba visual inmediata. PROHIBIDO abrir con saludos ("Hola amigos", "Bienvenidos", "Hoy te quiero presentar").',
    '3. HABLA COMO PERSONA REAL EN MÉXICO/LATAM: frases cortas, concretas, sensoriales y cotidianas. Traduce beneficios en imágenes físicas reales (lo que ves, tocas o sientes), nunca en adjetivos vacíos.',
    '4. CERO CLICHÉS PROHIBIDOS: jamás uses "solución integral", "revolucionario", "innovador", "de la más alta calidad", "transforma tu vida", "no esperes más", "pide el tuyo hoy", "descubre el poder" ni deletrees dominios ("punto com", "punto eme equis").',
    '5. MICRO-LOOPS DE RETENCIÓN: enlaza los cortes para que el espectador quiera ver el siguiente ("...pero eso no es lo peor", "...hasta que ves lo que pasa por dentro", "...y la razón 3 te va a ahorrar bastante").',
    '6. CIERRE NATIVO DE REELS/TIKTOK: CTA conversacional ligado a la oferta/garantía real ("Te dejo el link aquí abajo si lo quieres probar", "Mira la oferta aquí abajo antes de que se acabe el lote").',
    '7. HOOK LAB (3 ÁNGULOS): además del guion principal, entrega 3 variantes de hook alternas (`curiosity_gap`, `pain_contrarian`, `direct_proof`) listas para intercambiar la Escena 1 en 1 clic.',
    '',
    'FORMATO JSON ESTRICTO (devuelve SOLO JSON válido sin markdown):',
    '{"hookBanner":"TITULAR CORTO MAYUSCULAS MAX 38 CHARS","angleSummary":"1 frase explicando el ángulo ganador","hookVariants":[{"id":"curiosity_gap","label":"Curiosity Gap","text":"hook hablado 6-12 palabras","hookBanner":"BANNER CORTO"},{"id":"pain_contrarian","label":"Dolor / Contrarian","text":"hook hablado 6-12 palabras","hookBanner":"BANNER CORTO"},{"id":"direct_proof","label":"Prueba Directa","text":"hook hablado 6-12 palabras","hookBanner":"BANNER CORTO"}],"beats":[{"role":"hook|agitate|mechanism|proof|turn|payoff|cta","text":"frase hablada 6-12 palabras en español mexicano natural","visualIdea":"descripción breve en español de QUÉ se ve en pantalla en este corte","isProduct":false,"transition":"cut"}]}',
  ];

  if (fmt) {
    lines.push('', buildFormatScriptDirective(fmt, { targetSeconds }));
  }

  if (playbook) {
    lines.push('', `REGLAS NARRATIVAS DEL PLAYBOOK VISUAL (${playbook.name}):`, playbook.scriptRules);
  }

  if (normalizedBp) {
    const bpDirective = toScriptEngineDirective(normalizedBp, { targetSeconds });
    if (bpDirective) {
      lines.push('', bpDirective);
    }
  }

  return lines.join('\n');
}

/**
 * Stage 2 System Prompt: Director of Photography turning approved Spanish spoken beats
 * into clean English 9:16 single-frame `imagePrompt` + `motionPrompt`.
 */
export function buildStoryboardDirectorPrompt({
  styleModule = 'ugc_realista',
  formatId = null,
  styleDesc = '',
  referenceBlueprint = null,
} = {}) {
  const normalizedBp =
    referenceBlueprint && typeof referenceBlueprint === 'object'
      ? referenceBlueprint.version === BLUEPRINT_VERSION
        ? referenceBlueprint
        : buildReferenceBlueprint(referenceBlueprint)
      : null;
  const effectiveFormatId = formatId || normalizedBp?.scriptDNA?.matchedFormatId || null;
  const fmt = effectiveFormatId ? getAdFormatById(effectiveFormatId) : null;
  const playbook = getConceptPlaybook(styleModule);
  const refVisualDirective = normalizedBp ? toStoryboardDirectorDirective(normalizedBp) : '';

  const lines = [
    'You are an award-winning Commercial Director of Photography for vertical 9:16 social video ads.',
    'You receive an APPROVED Spanish spoken script beat-by-beat. DO NOT change the Spanish spoken `text` of any beat — your ONLY job is to craft ultra-coherent, cinematic English `imagePrompt` and `motionPrompt` for each beat.',
    '',
    'VISUAL CONTINUITY & SAFETY LAWS:',
    '1. Every `imagePrompt` MUST be ONE single full-frame 9:16 vertical shot — NEVER split panels, NEVER filmstrip, NEVER before/after collage grids inside a single image.',
    '2. STRICTLY ZERO text overlays, zero captions, zero watermarks, zero UI buttons, zero random words in `imagePrompt` or `motionPrompt` (the only permitted letters are the real product packaging label when `isProduct: true`).',
    '3. Keep the SAME protagonist, lighting temperature, and visual world coherent across consecutive scenes unless the beat intentionally shifts location.',
    '4. Every `motionPrompt` must describe EXACTLY 1 clear physical action + 1 smooth 24fps camera movement, zero flicker, no lipsync, no text.',
    '5. When `isProduct: true`, explicitly frame the real client product clearly in hand or hero tabletop with crisp verbatim packaging typography.',
    styleDesc ? `6. Base visual look: ${styleDesc}` : '',
    fmt?.visualDirection ? `7. Format visual signature (${fmt.name}): ${fmt.visualDirection}` : '',
    fmt?.motionDirection ? `8. Format camera motion feel: ${fmt.motionDirection}` : '',
    refVisualDirective ? `\n${refVisualDirective}` : '',
    playbook ? `\nMANDATORY PLAYBOOK VISUAL INVARIANTS (${playbook.name}):\n${playbook.scriptRules}` : '',
    '',
    'Return ONLY valid JSON without markdown:',
    '{"scenes":[{"index":1,"imagePrompt":"detailed English 9:16 single-frame prompt, strictly zero text overlays","motionPrompt":"smooth fluid 24fps single camera motion, zero flicker, no lipsync, no text","transition":"cut","isProduct":false}]}',
  ];

  return lines.filter(Boolean).join('\n');
}

/**
 * Extract simple product / benefit hints from a raw brief for deterministic blueprint templates.
 */
function extractBriefHints(brief = '') {
  const clean = String(brief || '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return { subject: 'tu producto', shortContext: 'tu rutina diaria' };
  }
  const firstSentence = clean.split(/[.!?\n]/)[0].trim();
  const words = firstSentence.split(/\s+/).filter(Boolean);
  const subject = words.slice(0, 3).join(' ').replace(/[,:;]+$/, '') || 'tu producto';
  return {
    subject: subject.length > 26 ? `${subject.slice(0, 24)}…` : subject,
    shortContext: firstSentence.slice(0, 90),
  };
}

/**
 * Deterministic, format-faithful E-com Script Blueprint builder.
 * Gives instant zero-cost editable beats + 3 Hook Lab variants (and acts as a clean
 * transparent fallback if external LLM keys are out of credit).
 */
export function buildBlueprintTemplateScript({
  brief = '',
  formatId = 'ugc_pas_confession',
  styleModule = null,
  targetSeconds = 45,
  referenceBlueprint = null,
} = {}) {
  const normalizedBp =
    referenceBlueprint && typeof referenceBlueprint === 'object'
      ? referenceBlueprint.version === BLUEPRINT_VERSION
        ? referenceBlueprint
        : buildReferenceBlueprint(referenceBlueprint)
      : null;
  const resolvedFormatId = formatId || normalizedBp?.scriptDNA?.matchedFormatId || 'ugc_pas_confession';
  const fmt = getAdFormatById(resolvedFormatId) || getAdFormatById('ugc_pas_confession');
  const resolvedStyle =
    styleModule ||
    normalizedBp?.visualDNA?.recommendedStyleModule ||
    fmt.recommendedStyleModule ||
    'ugc_realista';
  const playbook = getConceptPlaybook(resolvedStyle);
  const { subject } = extractBriefHints(brief);
  const targetCount = resolveTargetSceneCount({
    targetSeconds,
    formatId: fmt.id,
    referenceBlueprint: normalizedBp,
  });
  const baseBeats = fmt.beatBlueprint || [];

  const fillTemplate = (tpl) =>
    String(tpl || '')
      .replace(/\[producto\]/gi, subject)
      .replace(/\[marca\]/gi, subject)
      .replace(/\[problema\]/gi, 'este problema diario')
      .replace(/\[categoría\]/gi, 'opciones genéricas')
      .replace(/\[beneficio\]/gi, 'un cambio real')
      .replace(/\[alternativa común\]/gi, 'lo genérico de siempre')
      .replace(/\[alternativa vieja\]/gi, 'tu opción anterior')
      .replace(/\[opción común\]/gi, 'lo de siempre')
      .replace(/\[opción normal\]/gi, 'una opción común')
      .replace(/\[producto común\]/gi, 'el producto genérico')
      .replace(/\[hábito viejo\]/gi, 'seguir igual')
      .replace(/\[mito(?: popular)?\]/gi, 'lo que todos repiten')
      .replace(/\[tema\]/gi, subject)
      .replace(/\[objeción común\]/gi, 'realmente vale la pena')
      .replace(/\[duda #1\]/gi, 'no se nota la diferencia')
      .replace(/\[caso difícil\]/gi, 'uso diario real')
      .replace(/\[algo cotidiano\]/gi, 'la rutina diaria')
      .replace(/\[cosa\]/gi, 'rutina');

  const trimToWordBudget = (str, maxW = 11) => {
    const clean = String(str || '').replace(/\s+/g, ' ').trim();
    const parts = clean.split(' ');
    if (parts.length <= maxW) return clean;
    return `${parts.slice(0, maxW).join(' ').replace(/[,:;—-]+$/, '')}.`;
  };

  const hookTexts = (fmt.hookTemplates || []).map((t) => trimToWordBudget(fillTemplate(t), 12));
  const hookVariants = HOOK_ANGLE_META.map((meta, idx) => ({
    id: meta.id,
    label: meta.label,
    description: meta.description,
    text: hookTexts[idx] || hookTexts[0] || `Mira la diferencia real con ${subject} desde el primer uso.`,
    hookBanner: (playbook?.defaultHookBanner || fmt.name).toUpperCase().slice(0, 38),
  }));

  const defaultLinesByRole = {
    hook: hookVariants[0].text,
    agitate: 'Llevabas meses probando opciones baratas que prometen todo y fallan rápido.',
    escalation_1: 'Día uno piensas que no pasa nada y sigues aguantando lo mismo.',
    escalation_2: 'Para la segunda semana ya notas el desgaste y pierdes tiempo y dinero.',
    root_cause: 'El problema real no es lo que ves arriba, sino lo que pasa debajo.',
    problem_diagram: 'Lo tradicional ataca el síntoma dos minutos y luego todo vuelve igual.',
    diagnosis: 'Casi todos compran por empaque bonito sin revisar cómo está hecho por dentro.',
    explanation: 'Cuando revisas el detalle técnico te das cuenta por qué las opciones comunes fallan.',
    monologue: 'Otra vez prometiéndote que ahora sí vas a cambiar esto esta semana.',
    why_fails: 'Lo superficial apenas roza el problema y nunca llega a la causa real.',
    objection: 'Al principio yo también dudaba si de verdad se iba a notar el cambio.',
    control_side: 'Con la opción normal de siempre el resultado se queda corto al instante.',
    compare: 'Fíjate en la diferencia entre rellenos baratos y el componente real.',
    chaos: 'Cada mañana el mismo problema te roba energía y te arruina el plan.',
    diff_1: `Primero: la calidad y durabilidad de ${subject} se nota desde que lo tocas.`,
    diff_2: 'Segundo: lo usas en segundos sin complicarte la vida ni perder tiempo.',
    diff_3: 'Tercero: deja de gastar doble reemplazando cosas genéricas cada mes.',
    reason_1: `Razón uno: ${subject} resuelve el problema principal desde el primer uso.`,
    reason_2: 'Razón dos: está hecho con materiales y detalle pensados para durar.',
    reason_3: 'Y la razón tres es la mejor: ahorras tiempo y dinero desde la primera semana.',
    feature_1: `Mira el acabado real de ${subject} de cerca, cero plástico barato.`,
    feature_2: 'Viene listo para usar desde que abres la caja, sin vueltas.',
    turn: `Hasta que cambias por ${subject} y todo empieza a sentirse distinto.`,
    turning_point: `Ahí es donde entra ${subject} para atacar la causa de raíz.`,
    solution: `Con ${subject} resuelves esto en un solo paso dentro de tu rutina.`,
    mechanism: `Por dentro, ${subject} actúa directo donde más importa en segundos.`,
    mechanism_diagram: `${subject} simplifica el mecanismo para que funcione sin esfuerzo diario.`,
    standard: `Por eso ${subject} se enfocó en hacer bien lo que otros recortan.`,
    mention: `Desde que metí ${subject} en mi rutina diaria no he vuelto atrás.`,
    shift: `En cuanto empiezas con ${subject}, cambia por completo tu día.`,
    rebuttal: `Mira la prueba real con ${subject} en mano, sin filtros ni trucos.`,
    hero_side: `Ahora mira el lado con ${subject}: limpio, rápido y consistente.`,
    reveal: `Aquí tienes ${subject}: claro, transparente y sin rellenos escondidos.`,
    hero_reveal: `Entra ${subject} y en segundos pone todo en orden otra vez.`,
    ritual: `Textura, sensación y un paso rápido que disfrutas todos los días.`,
    before: 'Así se veía el problema antes: incómodo, lento y frustrante.',
    action: `Solo aplicas ${subject} en segundos y dejas que haga su trabajo.`,
    after: 'Mira el resultado real al instante, limpio y sin esfuerzo extra.',
    first_look: `Desde que sacas ${subject} de la caja sientes el peso y la calidad.`,
    first_test: 'Lo probamos en vivo ahorita mismo y el cambio se nota al momento.',
    answers: 'Casi todos contestaron lo mismo cuando les preguntamos por su experiencia.',
    live_test: `Cuando probaron ${subject} en vivo, la reacción habló sola.`,
    debunk: 'Esa creencia popular es justo lo que te hace tirar dinero mes tras mes.',
    reframe: `Cuando cambias el enfoque con ${subject}, el resultado es otro nivel.`,
    impact: 'Y lo peor es que esto pasa en casa todos los días sin darte cuenta.',
    pivot: `La forma más práctica de arreglarlo hoy es sumar ${subject}.`,
    texture_1: 'Mira ese acabado limpio y la sensación desde el primer segundo.',
    texture_2: 'Un solo movimiento y se siente la diferencia real en tu rutina.',
    demo_proof: `Mira en vivo cómo responde ${subject} justo en la duda más común.`,
    struggle: 'Rechazamos decenas de muestras baratas hasta lograr este estándar real.',
    social_proof: 'Cada semana salen cientos de pedidos y casi todos repiten compra.',
    proof: 'La diferencia se nota desde los primeros días y viene con garantía.',
    payoff: 'Tu rutina se siente más ligera, práctica y sin dolores de cabeza.',
    relief: 'Por fin descansas tranquilo sabiendo que esto realmente responde.',
    outcome: 'Lo notas fuera desde la primera semana sin cambiar toda tu vida.',
    benefit: 'Más rendimiento real en cada uso sin pagar de más.',
    victory: 'Problema resuelto y tu día corre como debería desde la mañana.',
    detail: 'Pensado para durar meses y cuidarte sin complicaciones.',
    verdict: 'Veredicto honesto: sí cumple el hype y vale cada peso.',
    bonus: 'Y lo mejor: incluye envío rápido y respaldo directo.',
    community: 'Hoy cientos de clientes ya lo tienen como básico diario.',
    guarantee: 'Lo pruebas en casa con garantía y cero riesgo.',
    cta: `Link de ${subject} aquí abajo si quieres probarlo hoy.`,
  };

  // Scale beats smoothly to match targetCount without repeating the hook or CTA
  const expanded = [];
  if (baseBeats.length >= targetCount) {
    for (let i = 0; i < targetCount; i++) {
      const idx = i === targetCount - 1 ? baseBeats.length - 1 : i;
      expanded.push(baseBeats[idx]);
    }
  } else {
    expanded.push(...baseBeats);
    const middlePool = baseBeats.slice(1, Math.max(2, baseBeats.length - 1));
    const extraNeeded = targetCount - baseBeats.length;
    const extraAngles = [
      { role: 'proof', label: 'Prueba Extra', durationSec: fmt.avgCutSeconds, maxWords: 11, showProduct: true, goal: 'Reforzar credibilidad con otro beneficio tangible' },
      { role: 'objection', label: 'Objeción Resuelta', durationSec: fmt.avgCutSeconds, maxWords: 11, showProduct: true, goal: 'Eliminar la duda principal antes del cierre' },
      { role: 'payoff', label: 'Beneficio Diario', durationSec: fmt.avgCutSeconds, maxWords: 10, showProduct: false, goal: 'Visualizar la mejora en el día a día' },
      { role: 'feature_2', label: 'Detalle Clave', durationSec: fmt.avgCutSeconds, maxWords: 10, showProduct: true, goal: 'Destacar un diferencial práctico del producto' },
    ];
    for (let k = 0; k < extraNeeded; k++) {
      const insertAt = Math.max(1, expanded.length - 1);
      const picked = extraAngles[k % extraAngles.length] || middlePool[k % middlePool.length];
      expanded.splice(insertAt, 0, picked);
    }
  }

  const rawScenes = expanded.map((beat, idx) => {
    const text = trimToWordBudget(
      defaultLinesByRole[beat.role] || `${beat.label}: ${subject} en acción real.`,
      idx === 0 ? 12 : Math.min(11, Number(beat.maxWords || 10)),
    );
    const visualContext = beat.showProduct
      ? `${fmt.visualDirection} Close-up showcasing the real client product (${subject}) clearly with readable packaging label, matching beat: ${beat.label}.`
      : `${fmt.visualDirection} Expressive vertical 9:16 moment depicting: ${beat.goal}.`;
    return {
      id: `s${idx + 1}`,
      index: idx + 1,
      role: beat.role,
      label: beat.label,
      text,
      imagePrompt: visualContext,
      motionPrompt: fmt.motionDirection,
      transition: 'cut',
      isProduct: Boolean(beat.showProduct),
    };
  });

  const guarded = enforcePlaybookPromptGuards(rawScenes, resolvedStyle);
  const quality = scoreScriptQuality(guarded, {
    targetSeconds,
    formatId: fmt.id,
    styleModule: resolvedStyle,
  });

  return {
    source: 'blueprint_template',
    provider: 'blueprint_template',
    adFormatId: fmt.id,
    adFormatName: fmt.name,
    scriptFramework: fmt.scriptFramework,
    styleModule: resolvedStyle,
    editingStyle: normalizedBp?.editingProfile?.presetId || fmt.recommendedEditingStyle,
    voiceId: fmt.recommendedVoice,
    hookBanner: hookVariants[0].hookBanner,
    angleSummary: normalizedBp
      ? `Plantilla clonada del ADN de referencia → ${fmt.name} (${fmt.scriptFramework}).`
      : `Plantilla estructurada de ${fmt.name} (${fmt.scriptFramework}) lista para personalizar.`,
    hookVariants,
    scenes: guarded,
    quality,
    ...(normalizedBp ? { referenceBlueprint: normalizedBp } : {}),
  };
}

/**
 * Apply a chosen Hook Lab variant cleanly onto Scene 1 + hookBanner.
 */
export function applyHookVariant(scriptResult, hookVariantId) {
  if (!scriptResult || !Array.isArray(scriptResult.scenes) || !scriptResult.scenes.length) {
    return scriptResult;
  }
  const chosen = (scriptResult.hookVariants || []).find((h) => h.id === hookVariantId);
  if (!chosen || !chosen.text) return scriptResult;
  const nextScenes = scriptResult.scenes.map((sc, idx) =>
    idx === 0 ? { ...sc, text: chosen.text } : sc,
  );
  return {
    ...scriptResult,
    selectedHookAngle: chosen.id,
    hookBanner: chosen.hookBanner || scriptResult.hookBanner,
    scenes: nextScenes,
    quality: scoreScriptQuality(nextScenes, {
      targetSeconds: nextScenes.length * 3,
      formatId: scriptResult.adFormatId || null,
      styleModule: scriptResult.styleModule || null,
    }),
  };
}

/**
 * Build a combined single-pass fallback prompt when running in fast mode or when
 * Stage 2 is folded into a single request (still using full E-com Format Blueprint + Anti-Cliché laws).
 */
export function buildEnhancedSinglePassSystemPrompt({
  styleModule = 'ugc_realista',
  formatId = null,
  targetSeconds = 45,
  referenceBlueprint = null,
} = {}) {
  const base = buildScriptSystemPrompt({ styleModule, targetSeconds });
  const parts = [base];
  if (formatId) {
    const directive = buildFormatScriptDirective(formatId, { targetSeconds });
    if (directive) parts.push(directive);
  }
  if (referenceBlueprint && typeof referenceBlueprint === 'object') {
    const bpDirective = toScriptEngineDirective(referenceBlueprint, { targetSeconds });
    if (bpDirective) parts.push(bpDirective);
  }
  parts.push(
    'CALIDAD OBLIGATORIA: incluye también `"hookVariants"` con 3 hooks alternativos (`curiosity_gap`, `pain_contrarian`, `direct_proof`) de 6-12 palabras cada uno. CERO saludos genéricos ni frases de radio.',
  );
  return parts.join('\n\n');
}
