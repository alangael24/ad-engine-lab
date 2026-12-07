/**
 * CreativeRush AI — Hosted Model Context Protocol (MCP) Streamable HTTP Server.
 *
 * Implements MCP Streamable HTTP JSON-RPC 2.0 (`protocolVersion: "2025-03-26"`),
 * compatible with Claude Web/Desktop, ChatGPT, Cursor, Claude Code, OpenClaw, and AGY.
 *
 * Public discovery & catalog tools (no auth required):
 *  - `initialize`, `ping`, `notifications/initialized`, `tools/list`
 *  - `list_voices`, `list_editing_styles`, `estimate_ad_route`
 *
 * Authenticated ad-production tools (`Authorization: Bearer cr_live_...` or Supabase JWT):
 *  - `inspect_website`, `resolve_reference_url`, `get_account_balance`,
 *    `create_ad_preview`, `render_ad_video`, `get_production_status`
 *
 * 100% Cloudflare Workers compatible (zero Node built-ins).
 */

import { authenticateBearer } from './api-tokens.js';
import { EDIT_COST_MXN, classifyEditOperation } from './edit-cost-policy.js';
import { UUID, readBounded, rpc } from './generations.js';
import { SCENE_CATEGORIES, estimateImageCostMxn, resolveSmartImageRoute } from './image-router.js';
import { resolveReferenceLinkRequest } from './reference-url-resolver.js';
import { approveStoryboardForAnimation, canStartStoryboardPreview } from './still-approval-gate.js';
import { inspectStore } from './store-import.js';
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

function jsonRpcError(id, code, message, data = undefined, status = 200) {
  const errObj = { code, message };
  if (data !== undefined) errObj.data = data;
  return mcpJsonResponse(
    {
      jsonrpc: '2.0',
      id: id ?? null,
      error: errObj,
    },
    status,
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

function modalDispatchHeaders(env = {}) {
  const headers = { 'content-type': 'application/json' };
  if (env.MODAL_WORKER_SECRET) {
    headers.authorization = `Bearer ${env.MODAL_WORKER_SECRET}`;
  }
  if (env.MODAL_PROXY_KEY && env.MODAL_PROXY_SECRET) {
    headers['Modal-Key'] = env.MODAL_PROXY_KEY;
    headers['Modal-Secret'] = env.MODAL_PROXY_SECRET;
  }
  return headers;
}

async function dispatchModalWorker(env, payload, fetchImpl = fetch) {
  const endpoint = String(env?.MODAL_ORCHESTRATOR_URL || '').trim();
  if (!endpoint.startsWith('https://')) {
    return { dispatched: false, reason: 'modal_not_configured', callId: null };
  }

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: modalDispatchHeaders(env),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    const ok = Boolean(res.ok && data?.ok !== false);
    return {
      dispatched: ok,
      queued: Boolean(data?.queued ?? ok),
      callId: data?.callId || data?.call_id || null,
      ...(ok ? {} : { reason: data?.error || `http_${res.status}` }),
    };
  } catch (err) {
    return {
      dispatched: false,
      reason: err?.name === 'TimeoutError' ? 'modal_timeout' : 'modal_dispatch_failed',
      callId: null,
    };
  }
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
 * Canonical registry of all 9 CreativeRush AI MCP tools.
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
    name: 'estimate_ad_route',
    authRequired: false,
    description:
      'Estimate exact smart image model routing (MiniMax H3-Image vs Nano Banana Gemini) and MXN cost for a single scene or a batch of ad scenes. Public tool (no authentication required).',
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          enum: [...SCENE_CATEGORIES],
          description: 'Optional explicit scene category.',
        },
        styleModule: {
          type: 'string',
          description: 'Visual style module (e.g. "ugc_realista", "pixar_3d", "producto_pro").',
        },
        sceneRole: {
          type: 'string',
          description: 'Scene role hint (e.g. "hook", "product_hero", "broll_pain", "character_consistency").',
        },
        prompt: {
          type: 'string',
          description: 'Visual scene prompt used to infer label density and pain-sensitive cues.',
        },
        productType: {
          type: 'string',
          description: 'Product category hint (e.g. "supplement", "skincare", "apparel").',
        },
        isProduct: {
          type: 'boolean',
          description: 'Whether this scene showcases a physical product packaging.',
        },
        labelDensity: {
          type: 'string',
          enum: ['none', 'minimal', 'dense'],
          description: 'Packaging label text density ("none", "minimal", or "dense").',
        },
        hasFaceReference: {
          type: 'boolean',
          description: 'True when preserving an uploaded human face identity (routes exclusively to H3-Image).',
        },
        brollPainSensitive: {
          type: 'boolean',
          description: 'True for pain/stress/fatigue emotional B-roll.',
        },
        hasReference: {
          type: 'boolean',
          description: 'Whether an input reference image is supplied for i2i generation.',
        },
        batchSize: {
          type: 'integer',
          minimum: 1,
          maximum: 75,
          description: 'Number of images generated in the same batch (defaults to 1).',
        },
        containerWarm: {
          type: 'boolean',
          description: 'Whether the GPU container is already warm (defaults to true).',
        },
        hasGeminiKey: {
          type: 'boolean',
          description: 'Whether Gemini / Nano Banana API key is available (defaults to true for estimation).',
        },
        scenes: {
          type: 'array',
          description: 'Optional list of scene descriptors to estimate an entire ad batch in one call.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              category: { type: 'string', enum: [...SCENE_CATEGORIES] },
              styleModule: { type: 'string' },
              sceneRole: { type: 'string' },
              prompt: { type: 'string' },
              productType: { type: 'string' },
              isProduct: { type: 'boolean' },
              labelDensity: { type: 'string', enum: ['none', 'minimal', 'dense'] },
              hasFaceReference: { type: 'boolean' },
              brollPainSensitive: { type: 'boolean' },
              hasReference: { type: 'boolean' },
            },
            additionalProperties: true,
          },
        },
        editChanges: {
          type: 'object',
          description: 'Optional post-render edit description to also estimate warm/cold edit policy routing in MXN.',
          additionalProperties: true,
        },
      },
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'inspect_website',
    authRequired: true,
    description:
      'Inspect a public HTTPS product or storefront URL to extract brand name, product photos, price, key benefits, trust signals, and ready-to-use `promptContext` for ad scripting. Requires authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public HTTPS URL of the product page, Shopify store, or landing page.',
        },
        sales: {
          type: 'boolean',
          description: 'Enable sales/direct-response landing extraction mode (defaults to false).',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
  }),

  Object.freeze({
    name: 'resolve_reference_url',
    authRequired: true,
    description:
      'Validate and resolve a public reference video URL (Meta Ad Library ?id=..., TikTok, Instagram Reels, YouTube, or direct MP4/MOV/WebM/M4V link) with SSRF protection. Requires authentication.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Public reference ad or video URL.',
        },
        preferModal: {
          type: 'boolean',
          description: 'Hand off direct video URLs to the Modal reference fetcher when configured (defaults to false).',
        },
      },
      required: ['url'],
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

async function toolEstimateAdRoute(args) {
  const hasGeminiKey = args.hasGeminiKey !== undefined ? Boolean(args.hasGeminiKey) : true;
  const containerWarm = args.containerWarm !== undefined ? Boolean(args.containerWarm) : true;

  const editPolicy =
    args.editChanges && typeof args.editChanges === 'object'
      ? {
          classification: classifyEditOperation(args.editChanges, {
            isContainerWarm: containerWarm,
            hasGeminiKey,
          }),
          unitCostsMxn: EDIT_COST_MXN,
        }
      : undefined;

  if (Array.isArray(args.scenes) && args.scenes.length > 0) {
    const batchSize = Math.max(1, Number(args.batchSize || args.scenes.length) || args.scenes.length);
    let totalEstimatedCostMxn = 0;
    const providerCounts = {};

    const sceneRoutes = args.scenes.map((scene, idx) => {
      const route = resolveSmartImageRoute({
        category: scene.category,
        styleModule: scene.styleModule || args.styleModule,
        sceneRole: scene.sceneRole,
        prompt: scene.prompt,
        productType: scene.productType || args.productType,
        isProduct: scene.isProduct,
        labelDensity: scene.labelDensity,
        hasFaceReference: scene.hasFaceReference,
        brollPainSensitive: scene.brollPainSensitive,
        hasReference: scene.hasReference,
        batchSize,
        containerWarm,
        hasGeminiKey,
      });

      const cost = estimateImageCostMxn({
        provider: route.primary.provider,
        resolution: route.primary.resolution,
        model: route.primary.models?.[0] || null,
        batchSize,
        containerWarm,
      });

      totalEstimatedCostMxn += cost.totalPerImageMxn;
      providerCounts[cost.provider] = (providerCounts[cost.provider] || 0) + 1;

      return {
        id: scene.id || `s${idx + 1}`,
        category: route.category,
        labelDensity: route.labelDensity,
        primaryProvider: route.primary.provider,
        resolution: route.primary.resolution,
        model: cost.model,
        useOcr: Boolean(route.primary.useOcr),
        coldOptimizationApplied: route.coldOptimizationApplied,
        chain: route.chain,
        costMxn: cost.totalPerImageMxn,
        estimatedLatencyS: cost.estimatedLatencyS,
        reason: route.reason,
      };
    });

    return {
      ok: true,
      mode: 'batch',
      currency: 'MXN',
      sceneCount: sceneRoutes.length,
      containerWarm,
      providerCounts,
      totalEstimatedCostMxn: Number(totalEstimatedCostMxn.toFixed(4)),
      scenes: sceneRoutes,
      ...(editPolicy ? { editPolicy } : {}),
    };
  }

  const batchSize = Math.max(1, Math.min(75, Math.round(Number(args.batchSize || 1) || 1)));
  const route = resolveSmartImageRoute({
    category: args.category,
    styleModule: args.styleModule,
    sceneRole: args.sceneRole,
    prompt: args.prompt,
    productType: args.productType,
    isProduct: args.isProduct,
    labelDensity: args.labelDensity,
    hasFaceReference: args.hasFaceReference,
    brollPainSensitive: args.brollPainSensitive,
    hasReference: args.hasReference,
    batchSize,
    containerWarm,
    hasGeminiKey,
  });

  const cost = estimateImageCostMxn({
    provider: route.primary.provider,
    resolution: route.primary.resolution,
    model: route.primary.models?.[0] || null,
    batchSize,
    containerWarm,
  });

  return {
    ok: true,
    mode: 'single',
    currency: 'MXN',
    batchSize,
    containerWarm,
    route: {
      category: route.category,
      labelDensity: route.labelDensity,
      brollPainSensitive: route.brollPainSensitive,
      coldOptimizationApplied: route.coldOptimizationApplied,
      primaryProvider: route.primary.provider,
      resolution: route.primary.resolution,
      useOcr: Boolean(route.primary.useOcr),
      task: route.primary.task,
      chain: route.chain,
      reason: route.reason,
    },
    cost,
    ...(editPolicy ? { editPolicy } : {}),
  };
}

async function toolInspectWebsite(args, { fetchImpl }) {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  if (!url) {
    throw new McpParamsError('Missing required parameter: "url" (public HTTPS URL).');
  }
  try {
    const result = await inspectStore(url, fetchImpl, { sales: Boolean(args.sales) });
    return {
      ok: true,
      url: result.url,
      brand: result.brand,
      products: result.products || [],
      websiteContext: result.websiteContext || null,
      promptContext: result.websiteContext?.promptContext || '',
    };
  } catch (err) {
    const code = err?.code || 'STORE_READ';
    const message =
      code === 'STORE_URL'
        ? 'URL inválida o no pública. Proporciona un enlace HTTPS público de tu tienda o producto.'
        : 'No pudimos leer esa página web. Verifica que sea pública o proporciona el enlace directo del producto.';
    throw new McpToolError(code, message);
  }
}

async function toolResolveReferenceUrl(args, { env, fetchImpl }) {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  if (!url) {
    throw new McpParamsError('Missing required parameter: "url" (Meta Ad Library, TikTok, IG, YouTube, or direct MP4 URL).');
  }
  const resolved = await resolveReferenceLinkRequest(url, env, fetchImpl, {
    preferModal: Boolean(args.preferModal),
  });
  const { status: _httpStatus, ...payload } = resolved;
  return payload;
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

  let styleDir;
  try {
    if (args.editingStyleId) {
      getEditingStylePreset(args.editingStyleId);
    }
    styleDir = resolveStyleDirection({
      moduleId: args.styleModule || null,
      editingStyleId: args.editingStyleId || null,
    });
  } catch (err) {
    throw new McpParamsError(
      err?.code === 'EDITING_STYLE_INVALID'
        ? `Invalid editingStyleId "${args.editingStyleId}". Call list_editing_styles for valid IDs.`
        : `Invalid styleModule "${args.styleModule}". Valid modules: ${PUBLIC_STYLE_MODULE_IDS.join(', ')}.`,
    );
  }

  let voiceId = styleDir.module.defaultVoiceId;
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
  const editingStyleId = args.editingStyleId ? String(args.editingStyleId).trim() : null;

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
        styleModule: styleDir.module.id,
        editingStyleId,
        aspectRatio,
        storyboardPreview: initialPreview,
      },
    })
    .select('id, revision')
    .single();

  if (ins.error) throw ins.error;

  const modalPayload = {
    action: 'prepare_preview',
    projectId,
    userId: user.id,
    brief,
    styleModule: styleDir.module.id,
    editingStyleId,
    voiceId,
    aspectRatio,
    targetSeconds,
    ...(hookBanner ? { hookBanner } : {}),
    ...(presetScenes ? { presetScenes } : {}),
    productAssetPath,
  };

  const dispatch = await dispatchModalWorker(env, modalPayload, fetchImpl);

  return {
    ok: true,
    projectId,
    revision: ins.data?.revision ?? 1,
    status: 'preparing_preview',
    callId: dispatch.callId,
    dispatched: dispatch.dispatched,
    styleModule: styleDir.module.id,
    editingStyleId,
    voiceId,
    aspectRatio,
    targetSeconds,
    usedPresetScenes: Boolean(presetScenes),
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

  const upd = await db
    .from('studio_projects')
    .update({
      data: {
        ...project.data,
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
    downloadUrlExpiresInSeconds: downloadUrl ? SIGNED_DOWNLOAD_TTL_SECONDS : null,
  };
}

const TOOL_HANDLERS = Object.freeze({
  list_voices: toolListVoices,
  list_editing_styles: toolListEditingStyles,
  estimate_ad_route: toolEstimateAdRoute,
  inspect_website: toolInspectWebsite,
  resolve_reference_url: toolResolveReferenceUrl,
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
    auth: 'Bearer cr_live_... (create at /api/tokens)',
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
        `Unknown tool "${toolName}". Call tools/list to inspect the 9 available CreativeRush AI tools.`,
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
          'Autorización requerida / Unauthorized: esta herramienta requiere un token personal `cr_live_...`. Crea uno en https://creativerushai.com/api/tokens (POST /api/tokens) y envíalo en el header `Authorization: Bearer cr_live_...`.',
          {
            tool: toolName,
            authScheme: 'Bearer cr_live_...',
            tokenEndpoint: 'https://creativerushai.com/api/tokens',
          },
          401,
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
