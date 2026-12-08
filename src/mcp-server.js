/**
 * CreativeRush AI — Hosted Model Context Protocol (MCP) Streamable HTTP Server.
 *
 * Implements MCP Streamable HTTP JSON-RPC 2.0 (`protocolVersion: "2025-03-26"`),
 * compatible with Claude Web/Desktop, ChatGPT, Cursor, Claude Code, OpenClaw, and AGY.
 *
 * Public discovery & catalog tools (no auth required):
 *  - `initialize`, `ping`, `notifications/initialized`, `tools/list`
 *  - `list_voices`, `list_editing_styles`, `list_ad_formats`
 *
 * Authenticated ad-production tools (`Authorization: Bearer cr_live_...` or Supabase JWT):
 *  - `get_account_balance`, `create_ad_preview`, `render_ad_video`, `get_production_status`
 *
 * 100% Cloudflare Workers compatible (zero Node built-ins).
 */

import {
  AD_FORMAT_CATEGORIES,
  AD_FORMAT_IDS,
  getAdFormatById,
  listAdFormats,
} from './ad-formats.js';
import { authenticateBearer } from './api-tokens.js';
import { UUID, readBounded, rpc } from './generations.js';
import {
  analyzeProductLabelWithOpenAI,
  dispatchModalOrchestrator,
  generateScriptWithOpenAI,
} from './modal-dispatch.js';
import { approveStoryboardForAnimation, canStartStoryboardPreview } from './still-approval-gate.js';
import { own } from './studio.js';
import {
  PRODUCTION_ERRORS,
  ensureServerlessWorkerHeartbeat,
  productionAccess,
  publicProduction,
} from './studio-production.js';
import {
  DEFAULT_EDITING_PRESET_ID,
  EDITING_STYLE_PRESETS,
  MAX_AD_DURATION_SECONDS,
  MAX_AD_SCENES,
  STYLE_MODULES,
  getEditingStylePreset,
  listEditingStylePresets,
  listPublicStyleModules,
  resolveStyleDirection,
} from './style-modules.js';
import { secondsBalance } from './video-packages.js';
import {
  DEFAULT_VOICE_ID,
  canonicalizeVoiceId,
  getVoiceLibraryFilters,
  listVoices,
} from './voice-library.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_NAME = 'creativerush-ai';
export const MCP_SERVER_VERSION = '1.0.0';
export const MCP_ENDPOINT_URL = 'https://creativerushai.com/api/mcp';
export const SIGNED_DOWNLOAD_TTL_SECONDS = 3600; // 1 hour

export const JSONRPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  UNAUTHORIZED: -32001,
});

const CORS_HEADERS = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, Mcp-Session-Id',
  'access-control-max-age': '86400',
});

const PUBLIC_STYLE_MODULE_IDS = Object.freeze(
  Object.values(STYLE_MODULES)
    .filter((m) => !m.requiresReference)
    .map((m) => m.id),
);

const EDITING_STYLE_IDS = Object.freeze(Object.keys(EDITING_STYLE_PRESETS));
const ALLOWED_ASPECT_RATIOS = Object.freeze(['9:16', '16:9', '1:1']);

class McpParamsError extends Error {
  constructor(message) {
    super(message);
    this.code = 'INVALID_PARAMS';
    this.isParamsError = true;
  }
}

class McpToolError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
    this.isToolError = true;
  }
}

function mcpJsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      'x-content-type-options': 'nosniff',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function jsonRpcResult(id, result, status = 200) {
  return mcpJsonResponse(
    {
      jsonrpc: '2.0',
      id: id ?? null,
      result,
    },
    status,
  );
}

function jsonRpcError(id, code, message, data = undefined, status = 200, extraHeaders = {}) {
  const errObj = { code, message };
  if (data !== undefined) errObj.data = data;
  return mcpJsonResponse(
    {
      jsonrpc: '2.0',
      id: id ?? null,
      error: errObj,
    },
    status,
    extraHeaders,
  );
}

function toolResultEnvelope(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    isError: Boolean(isError),
  };
}

async function dispatchModalWorker(env, payload, fetchImpl = fetch) {
  return dispatchModalOrchestrator(env, payload, { fetchImpl });
}

async function createSignedMediaUrl(db, path, { expiresIn = SIGNED_DOWNLOAD_TTL_SECONDS, download = false } = {}) {
  if (!path) return null;
  const { data, error } = await db.storage
    .from('studio-media')
    .createSignedUrl(path, expiresIn, download ? { download: true } : {});
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

async function hydratePreviewMediaUrls(db, preview) {
  if (!preview || typeof preview !== 'object') return preview;
  const hydrated = { ...preview };
  if (hydrated.audioPath) {
    try {
      const url = await createSignedMediaUrl(db, hydrated.audioPath, { expiresIn: SIGNED_DOWNLOAD_TTL_SECONDS });
      if (url) hydrated.audioUrl = url;
    } catch {
      // Keep existing URL if storage signing fails
    }
  }
  if (Array.isArray(hydrated.scenes)) {
    hydrated.scenes = await Promise.all(
      hydrated.scenes.map(async (scene) => {
        if (!scene?.imagePath) return scene;
        try {
          const imageUrl = await createSignedMediaUrl(db, scene.imagePath, { expiresIn: SIGNED_DOWNLOAD_TTL_SECONDS });
          return imageUrl ? { ...scene, imageUrl } : scene;
        } catch {
          return scene;
        }
      }),
    );
  }
  return hydrated;
}

/**
 * Canonical registry of all 7 CreativeRush AI MCP tools.
 */
export const MCP_TOOLS = Object.freeze([
  Object.freeze({
    name: 'list_voices',
    authRequired: false,
    description:
      'List all 6 verified LATAM Spanish narrator voices available for CreativeRush AI video ads, with optional tag, gender, or search filtering. Public tool (no authentication required).',
    inputSchema: {
      type: 'object',
      properties: {
        tag: {
          type: 'string',
          description: 'Optional comma-separated use-case tags (e.g. "ugc", "ecommerce", "salud", "storytelling").',
        },
        gender: {
          type: 'string',
          description: 'Optional gender filter ("female", "male", or "all").',
        },
        search: {
          type: 'string',
          description: 'Optional keyword search across voice name, tone, accent, and sample text.',
        },
      },
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'list_editing_styles',
    authRequired: false,
    description:
      'List all 8 Meta Reels/Stories Safe Zone editing styles (subtitles, pacing, color look, music ducking, hook banners) plus visual style modules. Public tool (no authentication required).',
    inputSchema: {
      type: 'object',
      properties: {
        includeStyleModules: {
          type: 'boolean',
          description: 'Include visual style modules (ugc_realista, pixar_3d, claymation, etc.) alongside the 8 editing presets. Defaults to true.',
        },
      },
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'list_ad_formats',
    authRequired: false,
    description:
      'List all 13 proven, industry-agnostic Meta Ad Library creative formats (with recommended editing style, LATAM voice, visual/motion direction, and beat structure), optionally filtered by category or hasProduct. Public tool (no authentication required).',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: [...AD_FORMAT_CATEGORIES],
          description: 'Optional format category filter (e.g. "pattern_interrupt", "product_demo", "story_drama", "educational", "authority", "ugc_native").',
        },
        hasProduct: {
          type: 'boolean',
          description: 'Optional filter for formats designed around a visible physical product hero (true) vs story/authority formats (false).',
        },
      },
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'get_account_balance',
    authRequired: true,
    description:
      'Fetch the authenticated account balance: available & reserved video_seconds, voice_clones_quota, and recent studio_projects. Requires authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        projectLimit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum number of recent studio_projects to return (default 10).',
        },
      },
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'create_ad_preview',
    authRequired: true,
    description:
      'Create a new studio_projects record and dispatch `prepare_preview` to Modal AdPipelineWorker (generates synced LATAM voice + storyboard keyframes). Supports optional `presetScenes` written directly by your AI assistant. Requires authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        brief: {
          type: 'string',
          description: 'Product/offer brief describing what to advertise, target audience, angle, and CTA.',
        },
        adFormatId: {
          type: 'string',
          enum: [...AD_FORMAT_IDS],
          description:
            'Optional proven Meta ad format ID from `list_ad_formats` (automatically applies its recommended editingStyleId and voiceId unless explicitly overridden).',
        },
        voiceId: {
          type: 'string',
          description: 'LATAM voice ID from `list_voices` (e.g. "latam_ugc_chica_mx"). Defaults to style module recommendation.',
        },
        editingStyleId: {
          type: 'string',
          enum: [...EDITING_STYLE_IDS],
          description: 'Editing style preset ID from `list_editing_styles` (e.g. "hormozi_bold", "tiktok_ugc_clean").',
        },
        styleModule: {
          type: 'string',
          enum: [...PUBLIC_STYLE_MODULE_IDS],
          description: 'Visual style module (defaults to "ugc_realista").',
        },
        aspectRatio: {
          type: 'string',
          enum: [...ALLOWED_ASPECT_RATIOS],
          description: 'Output video aspect ratio ("9:16", "16:9", or "1:1"). Defaults to "9:16".',
        },
        targetSeconds: {
          type: 'integer',
          minimum: 10,
          maximum: MAX_AD_DURATION_SECONDS,
          description: 'Target ad duration in seconds (10 to 300, defaults to 35).',
        },
        hookBanner: {
          type: 'string',
          description: 'Optional top hook banner headline (short, <= 42 chars).',
        },
        presetScenes: {
          type: 'array',
          minItems: 2,
          maxItems: MAX_AD_SCENES,
          description:
            'Optional array of >= 2 custom scenes generated directly by Claude/ChatGPT to skip auto-scripting.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              text: { type: 'string', description: 'Spoken Spanish voiceover line for this scene.' },
              imagePrompt: { type: 'string', description: 'Visual keyframe prompt in English.' },
              motionPrompt: { type: 'string', description: 'Camera/subject motion prompt in English.' },
              isProduct: { type: 'boolean', description: 'True when the scene features the physical product (720p).' },
              transition: { type: 'string', enum: ['cut', 'continue'] },
              duration: { type: 'number', minimum: 0.5, maximum: 15 },
            },
            required: ['text'],
            additionalProperties: true,
          },
        },
        productAssetPath: {
          type: 'string',
          description: 'Optional Supabase storage path to an uploaded product reference image in `generation-references`.',
        },
      },
      required: ['brief'],
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'render_ad_video',
    authRequired: true,
    description:
      'Approve a ready storyboard preview, atomically reserve video_seconds via `studio_production_start`, and dispatch `render_final` to Modal AdPipelineWorker to animate and assemble the final MP4 ad. Requires authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'UUID of the studio_projects record returned by `create_ad_preview`.',
        },
        requestId: {
          type: 'string',
          description: 'Optional idempotency UUID for this render request (auto-generated if omitted).',
        },
        editingStyleId: {
          type: 'string',
          enum: [...EDITING_STYLE_IDS],
          description: 'Optional editing style preset override for final FFmpeg assembly.',
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'get_production_status',
    authRequired: true,
    description:
      'Check storyboard preview status OR final video production/render status for a project or production ID. Automatically generates a 1-hour signed download URL when `status === "succeeded"`. Requires authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'UUID of the studio_projects record.',
        },
        productionId: {
          type: 'string',
          description: 'UUID of the studio_productions record.',
        },
      },
      additionalProperties: false,
    },
  }),
]);

const TOOL_BY_NAME = new Map(MCP_TOOLS.map((tool) => [tool.name, tool]));

export function listPublicMcpTools() {
  return MCP_TOOLS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
}

// ---------------------------------------------------------------------------
// Tool Implementations
// ---------------------------------------------------------------------------

async function toolListVoices(args) {
  const gender = typeof args.gender === 'string' ? args.gender : '';
  const tag = typeof args.tag === 'string' ? args.tag : '';
  const search = typeof args.search === 'string' ? args.search : '';
  const voices = listVoices({ gender, tag, search });
  return {
    ok: true,
    count: voices.length,
    defaultVoiceId: DEFAULT_VOICE_ID,
    filters: getVoiceLibraryFilters(),
    voices,
  };
}

async function toolListEditingStyles(args) {
  const includeStyleModules = args.includeStyleModules !== false;
  const editingStyles = listEditingStylePresets();
  return {
    ok: true,
    count: editingStyles.length,
    defaultEditingStyleId: DEFAULT_EDITING_PRESET_ID,
    editingStyles,
    ...(includeStyleModules ? { styleModules: listPublicStyleModules() } : {}),
  };
}

async function toolListAdFormats(args) {
  const category = typeof args.category === 'string' ? args.category.trim() : '';
  const hasProduct = typeof args.hasProduct === 'boolean' ? args.hasProduct : undefined;
  const formats = listAdFormats({ category, hasProduct });
  return {
    ok: true,
    count: formats.length,
    categories: [...AD_FORMAT_CATEGORIES],
    formats,
  };
}

async function toolGetAccountBalance(args, { auth }) {
  const { db, user } = auth;
  const projectLimit = Math.max(1, Math.min(20, Math.round(Number(args.projectLimit || 10) || 10)));

  const [seconds, balanceRes, projectsRes] = await Promise.all([
    secondsBalance(db, user.id),
    db
      .from('credit_balances')
      .select('voice_clones_quota')
      .eq('user_id', user.id)
      .maybeSingle(),
    db
      .from('studio_projects')
      .select('id, revision, data, created_at, updated_at')
      .eq('user_id', user.id)
      .order('updated_at', { ascending: false })
      .limit(projectLimit),
  ]);

  if (balanceRes.error) throw balanceRes.error;
  if (projectsRes.error) throw projectsRes.error;

  const voiceClonesQuota = Number.isFinite(Number(balanceRes.data?.voice_clones_quota))
    ? Math.max(0, Number(balanceRes.data.voice_clones_quota))
    : 0;

  const recentProjects = (projectsRes.data || []).map((p) => {
    const preview = p.data?.storyboardPreview || null;
    return {
      id: p.id,
      title: p.data?.title || 'Sin título',
      revision: p.revision,
      styleModule: p.data?.styleModule || preview?.styleModule || null,
      editingStyleId: p.data?.editingStyleId || preview?.editingStyleId || null,
      aspectRatio: p.data?.aspectRatio || preview?.aspectRatio || '9:16',
      previewStatus: preview?.status || null,
      sceneCount: Array.isArray(preview?.scenes) ? preview.scenes.length : 0,
      createdAt: p.created_at || null,
      updatedAt: p.updated_at || null,
    };
  });

  return {
    ok: true,
    userId: user.id,
    videoSeconds: {
      available: seconds.available,
      reserved: seconds.reserved,
      enabled: seconds.enabled,
    },
    voiceClonesQuota,
    recentProjects,
  };
}

function sanitizePresetScenes(rawScenes) {
  if (!Array.isArray(rawScenes)) return null;
  if (rawScenes.length < 2 || rawScenes.length > MAX_AD_SCENES) {
    throw new McpParamsError(`"presetScenes" must contain between 2 and ${MAX_AD_SCENES} scenes.`);
  }
  return rawScenes.map((sc, idx) => {
    if (!sc || typeof sc !== 'object') {
      throw new McpParamsError(`presetScenes[${idx}] must be an object.`);
    }
    const text = String(sc.text || '').trim();
    if (!text) {
      throw new McpParamsError(`presetScenes[${idx}].text is required and cannot be empty.`);
    }
    return {
      id: String(sc.id || `s${idx + 1}`).trim().slice(0, 32),
      text: text.slice(0, 500),
      ...(typeof sc.imagePrompt === 'string' && sc.imagePrompt.trim()
        ? { imagePrompt: sc.imagePrompt.trim().slice(0, 1200) }
        : {}),
      ...(typeof sc.motionPrompt === 'string' && sc.motionPrompt.trim()
        ? { motionPrompt: sc.motionPrompt.trim().slice(0, 800) }
        : {}),
      isProduct: Boolean(sc.isProduct),
      transition: idx > 0 && sc.transition === 'continue' ? 'continue' : 'cut',
      ...(Number.isFinite(Number(sc.duration)) ? { duration: Math.max(0.5, Math.min(15, Number(sc.duration))) } : {}),
    };
  });
}

async function toolCreateAdPreview(args, { auth, env, fetchImpl }) {
  const { db, user } = auth;
  const brief = typeof args.brief === 'string' ? args.brief.trim() : '';
  if (!brief) {
    throw new McpParamsError('Missing required parameter: "brief" (product/offer description).');
  }

  let adFormat = null;
  if (args.adFormatId !== undefined && args.adFormatId !== null && String(args.adFormatId).trim() !== '') {
    adFormat = getAdFormatById(args.adFormatId);
    if (!adFormat) {
      throw new McpParamsError(
        `Unknown adFormatId "${args.adFormatId}". Call list_ad_formats to see the 13 proven formats.`,
      );
    }
  }

  const effectiveEditingStyleId = args.editingStyleId
    ? String(args.editingStyleId).trim()
    : adFormat?.recommendedEditingStyle || null;
  const effectiveStyleModule = args.styleModule || adFormat?.recommendedStyleModule || null;

  let styleDir;
  try {
    if (effectiveEditingStyleId) {
      getEditingStylePreset(effectiveEditingStyleId);
    }
    styleDir = resolveStyleDirection({
      moduleId: effectiveStyleModule,
      editingStyleId: effectiveEditingStyleId,
    });
  } catch (err) {
    throw new McpParamsError(
      err?.code === 'EDITING_STYLE_INVALID'
        ? `Invalid editingStyleId "${args.editingStyleId}". Call list_editing_styles for valid IDs.`
        : `Invalid styleModule "${args.styleModule}". Valid modules: ${PUBLIC_STYLE_MODULE_IDS.join(', ')}.`,
    );
  }

  let voiceId = adFormat?.recommendedVoice || styleDir.module.defaultVoiceId;
  if (args.voiceId) {
    const canonical = canonicalizeVoiceId(args.voiceId);
    if (!canonical) {
      throw new McpParamsError(`Unknown voiceId "${args.voiceId}". Call list_voices to see verified LATAM voices.`);
    }
    voiceId = canonical;
  } else {
    voiceId = canonicalizeVoiceId(voiceId) || DEFAULT_VOICE_ID;
  }

  const aspectRatio = args.aspectRatio ? String(args.aspectRatio).trim() : '9:16';
  if (!ALLOWED_ASPECT_RATIOS.includes(aspectRatio)) {
    throw new McpParamsError(`Invalid aspectRatio "${aspectRatio}". Allowed values: ${ALLOWED_ASPECT_RATIOS.join(', ')}.`);
  }

  const targetSeconds = args.targetSeconds !== undefined ? Math.round(Number(args.targetSeconds)) : 35;
  if (!Number.isFinite(targetSeconds) || targetSeconds < 10 || targetSeconds > MAX_AD_DURATION_SECONDS) {
    throw new McpParamsError(`targetSeconds must be between 10 and ${MAX_AD_DURATION_SECONDS}.`);
  }

  const hookBanner = typeof args.hookBanner === 'string' ? args.hookBanner.trim().slice(0, 42) : '';
  const presetScenes = args.presetScenes !== undefined ? sanitizePresetScenes(args.presetScenes) : null;
  const productAssetPath = typeof args.productAssetPath === 'string' && args.productAssetPath.trim()
    ? args.productAssetPath.trim()
    : null;
  const editingStyleId = effectiveEditingStyleId;
  const adFormatId = adFormat?.id || null;

  const seconds = await secondsBalance(db, user.id);
  try {
    canStartStoryboardPreview({ availableSeconds: seconds.available, activePendingPreviews: 0 });
  } catch (err) {
    const code = err?.code || 'INSUFFICIENT_VIDEO_SECONDS';
    throw new McpToolError(
      code,
      PRODUCTION_ERRORS[code]?.[1] || 'Saldo insuficiente de video_seconds para preparar un preview.',
      { availableSeconds: seconds.available },
    );
  }

  const projectId = crypto.randomUUID();
  const title = brief.slice(0, 64);
  const initialPreview = {
    version: 1,
    status: 'preparing',
    projectId,
    ...(adFormatId ? { adFormatId } : {}),
    styleModule: styleDir.module.id,
    editingStyleId,
    voiceId,
    aspectRatio,
    targetSeconds,
    ...(hookBanner ? { hookBanner } : {}),
    scenes: presetScenes || [],
    createdAt: new Date().toISOString(),
  };

  const ins = await db
    .from('studio_projects')
    .insert({
      id: projectId,
      user_id: user.id,
      brand_snapshot: {},
      revision: 1,
      data: {
        productProfile: 'creator-v1',
        title,
        brief,
        ...(adFormatId ? { adFormatId } : {}),
        styleModule: styleDir.module.id,
        editingStyleId,
        aspectRatio,
        storyboardPreview: initialPreview,
      },
    })
    .select('id, revision')
    .single();

  if (ins.error) throw ins.error;

  let resolvedPresetScenes = presetScenes;
  let resolvedHookBanner = hookBanner;
  let productLabelAnalysis = null;
  let scriptProvider = presetScenes ? 'caller' : null;
  const scriptDiagnostics = [];
  if (
    !resolvedPresetScenes &&
    (env?.GEMINI_API_KEY ||
      env?.OPENAI_API_KEY ||
      env?.REFERENCE_OPENAI_KEY ||
      env?.EDITORIAL_ASTRA_API_KEY ||
      env?.REFERENCE_FLASH_KEY ||
      env?.OPENCODE_API_KEY)
  ) {
    const llmScript = await generateScriptWithOpenAI(env, {
      brief,
      styleModule: styleDir.module.id,
      adFormatId,
      targetSeconds,
      fetchImpl,
      diagnostics: scriptDiagnostics,
    });
    if (llmScript?.scenes?.length >= 2) {
      resolvedPresetScenes = llmScript.scenes;
      scriptProvider = llmScript.provider || 'llm';
      if (!resolvedHookBanner && llmScript.hookBanner) {
        resolvedHookBanner = llmScript.hookBanner;
      }
    }
  }
  if (
    productAssetPath &&
    (env?.GEMINI_API_KEY || env?.OPENAI_API_KEY || env?.REFERENCE_OPENAI_KEY || env?.EDITORIAL_ASTRA_API_KEY)
  ) {
    try {
      const signedProd = await db.storage
        .from('generation-references')
        .createSignedUrl(productAssetPath, 900);
      if (signedProd?.data?.signedUrl) {
        productLabelAnalysis = await analyzeProductLabelWithOpenAI(env, {
          productSignedUrl: signedProd.data.signedUrl,
          productHint: brief,
          fetchImpl,
        });
      }
    } catch {}
  }

  const modalPayload = {
    action: 'prepare_preview',
    projectId,
    userId: user.id,
    brief,
    ...(adFormatId ? { adFormatId } : {}),
    styleModule: styleDir.module.id,
    editingStyleId,
    voiceId,
    aspectRatio,
    targetSeconds,
    ...(resolvedHookBanner ? { hookBanner: resolvedHookBanner } : {}),
    ...(resolvedPresetScenes ? { presetScenes: resolvedPresetScenes } : {}),
    ...(productLabelAnalysis ? { productLabelAnalysis } : {}),
    productAssetPath,
  };

  const dispatch = await dispatchModalWorker(env, modalPayload, fetchImpl);
  if (!dispatch.dispatched) {
    throw new McpToolError(
      'PRODUCTION_OFFLINE',
      `No pudimos despachar el preview al worker GPU (${dispatch.reason || 'modal_dispatch_failed'}).`,
      { projectId, reason: dispatch.reason || 'modal_dispatch_failed' },
    );
  }

  return {
    ok: true,
    projectId,
    revision: ins.data?.revision ?? 1,
    status: 'preparing_preview',
    callId: dispatch.callId,
    dispatched: dispatch.dispatched,
    adFormatId,
    styleModule: styleDir.module.id,
    editingStyleId,
    voiceId,
    aspectRatio,
    targetSeconds,
    usedPresetScenes: Boolean(resolvedPresetScenes),
    ...(scriptProvider ? { scriptProvider } : {}),
    ...(!resolvedPresetScenes && scriptDiagnostics.length ? { scriptDiagnostics } : {}),
    availableSeconds: seconds.available,
  };
}

function normalizePreviewForApproval(preview) {
  if (!preview || typeof preview !== 'object' || !Array.isArray(preview.scenes) || preview.scenes.length === 0) {
    return null;
  }
  const status =
    preview.status === 'awaiting_approval' || preview.status === 'awaiting_still_approval'
      ? 'awaiting_still_approval'
      : preview.status;

  const computedDuration = preview.scenes.reduce((acc, sc) => {
    const dur = Number.isFinite(Number(sc.duration))
      ? Number(sc.duration)
      : Number.isFinite(Number(sc.end)) && Number.isFinite(Number(sc.start))
        ? Number(sc.end) - Number(sc.start)
        : 4;
    return acc + Math.max(0.5, dur);
  }, 0);

  const totalDurationSeconds = Math.ceil(
    Number.isFinite(Number(preview.totalDurationSeconds)) && Number(preview.totalDurationSeconds) > 0
      ? Number(preview.totalDurationSeconds)
      : Number.isFinite(Number(preview.totalDuration)) && Number(preview.totalDuration) > 0
        ? Number(preview.totalDuration)
        : computedDuration,
  );

  return {
    ...preview,
    status,
    totalDurationSeconds,
  };
}

async function toolRenderAdVideo(args, { auth, env, fetchImpl }) {
  const { db, user } = auth;
  const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
  if (!UUID.test(projectId)) {
    throw new McpParamsError('Invalid or missing parameter: "projectId" must be a valid UUID.');
  }

  let requestId = crypto.randomUUID();
  if (args.requestId !== undefined) {
    const rawReqId = String(args.requestId || '').trim();
    if (!UUID.test(rawReqId)) {
      throw new McpParamsError('Invalid parameter: "requestId" must be a valid UUID.');
    }
    requestId = rawReqId;
  }

  let editingStyleId = null;
  if (args.editingStyleId !== undefined) {
    try {
      getEditingStylePreset(args.editingStyleId);
      editingStyleId = String(args.editingStyleId).trim();
    } catch {
      throw new McpParamsError(`Invalid editingStyleId "${args.editingStyleId}". Call list_editing_styles for valid IDs.`);
    }
  }

  let project;
  try {
    project = await own(db, 'studio_projects', user.id, projectId);
  } catch {
    throw new McpToolError('STUDIO_NOT_FOUND', 'No encontramos ese proyecto en tu cuenta.');
  }

  const normalizedPreview = normalizePreviewForApproval(project.data?.storyboardPreview);
  if (!normalizedPreview) {
    throw new McpToolError(
      'PREVIEW_NOT_READY',
      'El preview del storyboard aún no está listo o no contiene escenas. Consulta get_production_status primero.',
    );
  }

  const seconds = await secondsBalance(db, user.id);
  let approved;
  try {
    approved = approveStoryboardForAnimation(normalizedPreview, {
      availableSeconds: seconds.available,
    });
  } catch (err) {
    const code = err?.code || 'PRODUCTION_INVALID';
    throw new McpToolError(
      code,
      PRODUCTION_ERRORS[code]?.[1] || 'No se pudo aprobar el storyboard para renderizar.',
      { previewStatus: normalizedPreview.status, availableSeconds: seconds.available },
    );
  }

  const nextPreview = {
    ...approved,
    ...(editingStyleId ? { editingStyleId } : {}),
    approvedAt: new Date().toISOString(),
  };

  const scriptDraft = String(
    project.data?.scriptDraft ||
      nextPreview.scenes.map((sc) => String(sc?.text || '').trim()).filter(Boolean).join(' ') ||
      project.data?.brief ||
      'Anuncio CreativeRush',
  ).trim().slice(0, 2950);
  const nextBrandSnapshot = {
    ...(project.brand_snapshot || {}),
    productAssetId:
      project.brand_snapshot?.productAssetId ||
      nextPreview.productAssetPath ||
      project.data?.productAssetPath ||
      'storyboard-approved',
  };

  const upd = await db
    .from('studio_projects')
    .update({
      brand_snapshot: nextBrandSnapshot,
      data: {
        ...project.data,
        scriptDraft,
        ...(editingStyleId ? { editingStyleId } : {}),
        storyboardPreview: nextPreview,
      },
      revision: project.revision + 1,
    })
    .eq('id', project.id)
    .eq('user_id', user.id)
    .eq('revision', project.revision)
    .select('id, revision')
    .single();

  if (upd.error) throw upd.error;

  const hasAccess = await productionAccess(db, env, user.id);
  if (!hasAccess) {
    throw new McpToolError(
      'PRODUCTION_OFFLINE',
      PRODUCTION_ERRORS.PRODUCTION_OFFLINE[1],
    );
  }

  await ensureServerlessWorkerHeartbeat(db, env);

  let job;
  try {
    job = await rpc(db, 'studio_production_start', {
      p_user: user.id,
      p_id: requestId,
      p_project: project.id,
      p_expected: upd.data.revision,
      p_enabled: true,
    });
  } catch (err) {
    const code = Object.keys(PRODUCTION_ERRORS).find((c) => c === err?.code || c === err?.message);
    if (code) {
      throw new McpToolError(code, PRODUCTION_ERRORS[code][1]);
    }
    throw err;
  }

  const production = publicProduction(job);
  const dispatch = await dispatchModalWorker(
    env,
    {
      action: 'render_final',
      productionId: production.id,
      projectId: project.id,
      userId: user.id,
      ...(editingStyleId ? { editingStyleId } : {}),
    },
    fetchImpl,
  );
  if (!dispatch.dispatched) {
    throw new McpToolError(
      'PRODUCTION_OFFLINE',
      `No pudimos despachar el render al worker GPU (${dispatch.reason || 'modal_dispatch_failed'}).`,
      { projectId: project.id, productionId: production.id, reason: dispatch.reason || 'modal_dispatch_failed' },
    );
  }

  return {
    ok: true,
    projectId: project.id,
    productionId: production.id,
    revision: upd.data.revision,
    status: production.status || 'queued',
    stage: production.stage || null,
    callId: dispatch.callId,
    dispatched: dispatch.dispatched,
    reservedSeconds: approved.videoSecondsCharged,
  };
}

async function toolGetProductionStatus(args, { auth }) {
  const { db, user } = auth;
  const rawProjectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
  const rawProductionId = typeof args.productionId === 'string' ? args.productionId.trim() : '';

  if (!rawProjectId && !rawProductionId) {
    throw new McpParamsError('Provide at least one of "projectId" or "productionId" (UUID).');
  }
  if (rawProjectId && !UUID.test(rawProjectId)) {
    throw new McpParamsError('Invalid parameter: "projectId" must be a valid UUID.');
  }
  if (rawProductionId && !UUID.test(rawProductionId)) {
    throw new McpParamsError('Invalid parameter: "productionId" must be a valid UUID.');
  }

  let project = null;
  let rawProduction = null;

  if (rawProductionId) {
    const prodRes = await db
      .from('studio_productions')
      .select('*')
      .eq('id', rawProductionId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (prodRes.error) throw prodRes.error;
    if (!prodRes.data) {
      throw new McpToolError('STUDIO_NOT_FOUND', 'No encontramos esa producción en tu cuenta.');
    }
    rawProduction = prodRes.data;

    const targetProjectId = rawProjectId || rawProduction.project_id;
    if (targetProjectId && UUID.test(targetProjectId)) {
      const projRes = await db
        .from('studio_projects')
        .select('*')
        .eq('id', targetProjectId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!projRes.error && projRes.data) {
        project = projRes.data;
      }
    }
  } else {
    try {
      project = await own(db, 'studio_projects', user.id, rawProjectId);
    } catch {
      throw new McpToolError('STUDIO_NOT_FOUND', 'No encontramos ese proyecto en tu cuenta.');
    }

    const prodRes = await db
      .from('studio_productions')
      .select('*')
      .eq('project_id', project.id)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (prodRes.error) throw prodRes.error;
    rawProduction = prodRes.data?.[0] || null;
  }

  const production = rawProduction ? publicProduction(rawProduction) : null;
  const preview = project?.data?.storyboardPreview
    ? await hydratePreviewMediaUrls(db, project.data.storyboardPreview)
    : null;

  let renderRow = null;
  let downloadUrl = null;

  if (production?.status === 'succeeded') {
    if (production.renderId) {
      const r = await db
        .from('studio_renders')
        .select('id, status, result_path, quality_status, created_at')
        .eq('id', production.renderId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (!r.error && r.data) renderRow = r.data;
    }

    if (!renderRow) {
      const r = await db
        .from('studio_renders')
        .select('id, status, result_path, quality_status, created_at')
        .eq('production_id', production.id)
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1);
      if (!r.error && r.data?.[0]) renderRow = r.data[0];
    }

    if (renderRow?.result_path) {
      downloadUrl = await createSignedMediaUrl(db, renderRow.result_path, {
        expiresIn: SIGNED_DOWNLOAD_TTL_SECONDS,
        download: true,
      });
    }
  } else if (!production && project?.id) {
    // Support render-only lookups on studio_renders when a render succeeded without a production row
    const r = await db
      .from('studio_renders')
      .select('id, status, result_path, quality_status, created_at')
      .eq('project_id', project.id)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1);
    if (!r.error && r.data?.[0]) {
      renderRow = r.data[0];
      if (renderRow.status === 'succeeded' && renderRow.result_path) {
        downloadUrl = await createSignedMediaUrl(db, renderRow.result_path, {
          expiresIn: SIGNED_DOWNLOAD_TTL_SECONDS,
          download: true,
        });
      }
    }
  }

  const effectiveStatus =
    production?.status ||
    renderRow?.status ||
    preview?.status ||
    'draft';

  return {
    ok: true,
    projectId: project?.id || rawProduction?.project_id || null,
    status: effectiveStatus,
    project: project
      ? {
          id: project.id,
          title: project.data?.title || 'Tu anuncio',
          revision: project.revision,
        }
      : null,
    previewStatus: preview?.status || null,
    preview,
    production,
    render: renderRow
      ? {
          id: renderRow.id,
          status: renderRow.status,
          qualityStatus: renderRow.quality_status || null,
          resultPath: renderRow.result_path || null,
          createdAt: renderRow.created_at || null,
        }
      : null,
    downloadUrl,
    mobilePreviewUrl: downloadUrl
      ? `https://creativerushai.com/ver/?src=${encodeURIComponent(downloadUrl)}&title=${encodeURIComponent((project?.data?.title || 'Tu anuncio').slice(0, 56))}`
      : null,
    downloadUrlExpiresInSeconds: downloadUrl ? SIGNED_DOWNLOAD_TTL_SECONDS : null,
  };
}

const TOOL_HANDLERS = Object.freeze({
  list_voices: toolListVoices,
  list_editing_styles: toolListEditingStyles,
  list_ad_formats: toolListAdFormats,
  get_account_balance: toolGetAccountBalance,
  create_ad_preview: toolCreateAdPreview,
  render_ad_video: toolRenderAdVideo,
  get_production_status: toolGetProductionStatus,
});

// ---------------------------------------------------------------------------
// HTTP & JSON-RPC 2.0 Entry Point
// ---------------------------------------------------------------------------

export function buildDiscoveryPayload() {
  return {
    ok: true,
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
    protocol: 'mcp-streamable-http',
    protocolVersion: MCP_PROTOCOL_VERSION,
    endpoint: MCP_ENDPOINT_URL,
    auth: 'OAuth 2.1 (recommended, auto-discovered) or Bearer cr_live_... (create at /api/tokens)',
    oauth: {
      protectedResourceMetadata: 'https://creativerushai.com/.well-known/oauth-protected-resource',
      authorizationServerMetadata: 'https://creativerushai.com/.well-known/oauth-authorization-server',
      docs: 'https://creativerushai.com/mcp/',
    },
    tools: MCP_TOOLS.map(({ name, description, authRequired }) => ({
      name,
      description,
      authRequired,
    })),
  };
}

async function parseJsonRpcBody(request) {
  const bytes = await readBounded(request, 256000);
  const raw = new TextDecoder().decode(bytes);
  return JSON.parse(raw);
}

/**
 * Handles all HTTP methods for `/api/mcp` (`OPTIONS`, `GET`, `POST`).
 */
export async function handleMcpRequest(context, { db = null, fetchImpl = fetch } = {}) {
  const method = String(context?.request?.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS_HEADERS,
        'cache-control': 'public, max-age=86400',
      },
    });
  }

  if (method === 'GET') {
    return mcpJsonResponse(buildDiscoveryPayload(), 200);
  }

  if (method !== 'POST') {
    return mcpJsonResponse(
      { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use GET for discovery, OPTIONS for CORS, or POST for MCP JSON-RPC 2.0.' },
      405,
    );
  }

  let body;
  try {
    body = await parseJsonRpcBody(context.request);
  } catch {
    return jsonRpcError(null, JSONRPC_ERRORS.PARSE_ERROR, 'Parse error: invalid JSON payload.', undefined, 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return jsonRpcError(
      body?.id ?? null,
      JSONRPC_ERRORS.INVALID_REQUEST,
      'Invalid Request: expected JSON-RPC 2.0 object with "jsonrpc": "2.0" and string "method".',
      undefined,
      400,
    );
  }

  const rpcId = body.id;
  const rpcMethod = body.method.trim();
  const params = body.params;

  // 1. Public lifecycle & discovery methods (no auth required)
  if (rpcMethod === 'notifications/initialized') {
    return mcpJsonResponse({ ok: true }, 202);
  }

  if (rpcMethod === 'ping') {
    return jsonRpcResult(rpcId, {});
  }

  if (rpcMethod === 'initialize') {
    return jsonRpcResult(rpcId, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION,
      },
    });
  }

  if (rpcMethod === 'tools/list') {
    return jsonRpcResult(rpcId, {
      tools: listPublicMcpTools(),
    });
  }

  // 2. Tool execution (`tools/call`)
  if (rpcMethod === 'tools/call') {
    if (!params || typeof params !== 'object' || typeof params.name !== 'string' || !params.name.trim()) {
      return jsonRpcError(
        rpcId,
        JSONRPC_ERRORS.INVALID_PARAMS,
        'Invalid params: "params.name" (tool name) is required.',
      );
    }

    const toolName = params.name.trim();
    const toolDef = TOOL_BY_NAME.get(toolName);
    const handler = TOOL_HANDLERS[toolName];
    if (!toolDef || !handler) {
      return jsonRpcError(
        rpcId,
        JSONRPC_ERRORS.INVALID_PARAMS,
        `Unknown tool "${toolName}". Call tools/list to inspect the 7 available CreativeRush AI tools.`,
      );
    }

    const toolArgs = params.arguments === undefined ? {} : params.arguments;
    if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
      return jsonRpcError(
        rpcId,
        JSONRPC_ERRORS.INVALID_PARAMS,
        'Invalid params: "params.arguments" must be a JSON object.',
      );
    }

    let auth = null;
    if (toolDef.authRequired) {
      try {
        auth = await authenticateBearer(context.request, context.env, {
          db,
          waitUntil: context.waitUntil,
        });
      } catch (err) {
        console.error('mcp_auth_error', err?.message || 'unknown');
        return jsonRpcError(
          rpcId,
          JSONRPC_ERRORS.INTERNAL_ERROR,
          'Authentication backend unavailable. Please retry shortly.',
          undefined,
          503,
        );
      }

      if (!auth?.user?.id) {
        return jsonRpcError(
          rpcId,
          JSONRPC_ERRORS.UNAUTHORIZED,
          'Autorización requerida / Unauthorized: conéctate con OAuth en https://creativerushai.com/mcp/ o envía un token personal `Authorization: Bearer cr_live_...`.',
          {
            tool: toolName,
            authScheme: 'OAuth 2.1 / Bearer cr_live_...',
            oauthMetadata: 'https://creativerushai.com/.well-known/oauth-protected-resource',
            tokenEndpoint: 'https://creativerushai.com/api/tokens',
          },
          401,
          {
            'www-authenticate':
              'Bearer realm="creativerush", resource_metadata="https://creativerushai.com/.well-known/oauth-protected-resource", scope="mcp ads"',
          },
        );
      }
    }

    try {
      const result = await handler(toolArgs, {
        auth,
        env: context.env || {},
        request: context.request,
        fetchImpl,
      });
      return jsonRpcResult(rpcId, toolResultEnvelope(result, false));
    } catch (err) {
      if (err?.isParamsError) {
        return jsonRpcError(rpcId, JSONRPC_ERRORS.INVALID_PARAMS, err.message);
      }
      if (err?.isToolError) {
        return jsonRpcResult(
          rpcId,
          toolResultEnvelope(
            {
              ok: false,
              code: err.code,
              error: err.message,
              ...(err.extra || {}),
            },
            true,
          ),
        );
      }
      console.error('mcp_tool_failed', toolName, err?.code || err?.message || 'unknown');
      return jsonRpcResult(
        rpcId,
        toolResultEnvelope(
          {
            ok: false,
            code: 'TOOL_EXECUTION_FAILED',
            error: 'No pudimos completar la herramienta en este momento. Inténtalo de nuevo.',
          },
          true,
        ),
      );
    }
  }

  return jsonRpcError(
    rpcId,
    JSONRPC_ERRORS.METHOD_NOT_FOUND,
    `Method not found: "${rpcMethod}". Supported methods: initialize, ping, notifications/initialized, tools/list, tools/call.`,
  );
}
