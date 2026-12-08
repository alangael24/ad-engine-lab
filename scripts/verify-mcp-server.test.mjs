import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TOKEN_PREFIX,
  MAX_ACTIVE_TOKENS,
  generateApiToken,
  hashApiToken,
  extractTokenPrefix,
  maskToken,
  authenticateBearer,
  handleTokensRequest,
} from '../src/api-tokens.js';

import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
  JSONRPC_ERRORS,
  SIGNED_DOWNLOAD_TTL_SECONDS,
  handleMcpRequest,
} from '../src/mcp-server.js';

import {
  AD_FORMATS,
  listAdFormats,
  getAdFormatById,
} from '../src/ad-formats.js';

import {
  UPLOAD_SIZE_LIMITS,
  handleUploadRequest,
} from '../functions/api/upload.js';

// ---------------------------------------------------------------------------
// In-Memory Mock Supabase Client (supports tables, filters, RPC, storage, auth)
// ---------------------------------------------------------------------------

function createMockSupabase({
  jwtUsers = {},
  initialTables = {},
  rpcHandlers = {},
} = {}) {
  const tables = {
    api_tokens: [],
    credit_balances: [],
    video_seconds_reservations: [],
    studio_projects: [],
    studio_productions: [],
    studio_renders: [],
    studio_production_workers: [],
    ...Object.fromEntries(
      Object.entries(initialTables).map(([k, v]) => [k, v.map((row) => ({ ...row }))]),
    ),
  };

  const rpcCalls = [];
  const signedUrlCalls = [];
  const uploadCalls = [];

  function makeQuery(tableName) {
    const state = {
      op: 'select',
      selectCols: '*',
      selectOpts: {},
      filters: [],
      orderBy: null,
      limitCount: null,
      payload: null,
      singleMode: null,
    };

    const applyFilters = (rows) =>
      rows.filter((row) =>
        state.filters.every((f) => {
          if (f.kind === 'eq') return row[f.col] === f.val;
          if (f.kind === 'is') return (row[f.col] ?? null) === f.val;
          if (f.kind === 'gt') return row[f.col] > f.val;
          return true;
        }),
      );

    const execute = async () => {
      const list = tables[tableName] || (tables[tableName] = []);

      if (state.op === 'insert') {
        const rowsToInsert = (Array.isArray(state.payload) ? state.payload : [state.payload]).map((item) => ({
          id: item.id || crypto.randomUUID(),
          created_at: item.created_at || new Date().toISOString(),
          updated_at: item.updated_at || new Date().toISOString(),
          revoked_at: item.revoked_at ?? null,
          last_used_at: item.last_used_at ?? null,
          ...item,
        }));
        list.push(...rowsToInsert);
        const out = rowsToInsert.map((r) => ({ ...r }));
        if (state.singleMode === 'single') return { data: out[0] ?? null, error: null };
        if (state.singleMode === 'maybeSingle') return { data: out[0] ?? null, error: null };
        return { data: out, error: null };
      }

      if (state.op === 'upsert') {
        const rowsToUpsert = Array.isArray(state.payload) ? state.payload : [state.payload];
        for (const item of rowsToUpsert) {
          const idx = list.findIndex((r) => r.id === item.id);
          if (idx >= 0) list[idx] = { ...list[idx], ...item };
          else list.push({ ...item });
        }
        return { data: rowsToUpsert, error: null };
      }

      if (state.op === 'update') {
        const matched = applyFilters(list);
        const updated = matched.map((row) => {
          Object.assign(row, state.payload);
          return { ...row };
        });
        if (state.singleMode === 'single') {
          return updated.length
            ? { data: updated[0], error: null }
            : { data: null, error: { message: 'Row not found' } };
        }
        if (state.singleMode === 'maybeSingle') {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      // select
      let matched = applyFilters(list).map((r) => ({ ...r }));
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        matched.sort((a, b) => {
          const av = a[col] ?? '';
          const bv = b[col] ?? '';
          if (av === bv) return 0;
          return ascending ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1);
        });
      }
      if (state.selectOpts?.head) {
        return { data: null, count: matched.length, error: null };
      }
      if (state.limitCount != null) {
        matched = matched.slice(0, state.limitCount);
      }
      if (state.singleMode === 'single') {
        return matched.length
          ? { data: matched[0], error: null }
          : { data: null, error: { message: 'No rows found' } };
      }
      if (state.singleMode === 'maybeSingle') {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, count: matched.length, error: null };
    };

    const builder = {
      select(cols = '*', opts = {}) {
        state.selectCols = cols;
        state.selectOpts = opts || {};
        return builder;
      },
      insert(payload) {
        state.op = 'insert';
        state.payload = payload;
        return builder;
      },
      upsert(payload) {
        state.op = 'upsert';
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.op = 'update';
        state.payload = payload;
        return builder;
      },
      eq(col, val) {
        state.filters.push({ kind: 'eq', col, val });
        return builder;
      },
      is(col, val) {
        state.filters.push({ kind: 'is', col, val });
        return builder;
      },
      gt(col, val) {
        state.filters.push({ kind: 'gt', col, val });
        return builder;
      },
      order(col, { ascending = true } = {}) {
        state.orderBy = { col, ascending };
        return builder;
      },
      limit(n) {
        state.limitCount = n;
        return builder;
      },
      single() {
        state.singleMode = 'single';
        return execute();
      },
      maybeSingle() {
        state.singleMode = 'maybeSingle';
        return execute();
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    tables,
    rpcCalls,
    signedUrlCalls,
    uploadCalls,
    auth: {
      async getUser(jwt) {
        const user = jwtUsers[jwt];
        if (!user) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user }, error: null };
      },
    },
    from(tableName) {
      return makeQuery(tableName);
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (rpcHandlers[name]) {
        return rpcHandlers[name](args, tables);
      }
      return { data: null, error: { message: `Unhandled RPC ${name}` } };
    },
    storage: {
      from(bucket) {
        return {
          async upload(path, bytes, options = {}) {
            uploadCalls.push({
              bucket,
              path,
              sizeBytes: bytes?.byteLength ?? bytes?.length ?? 0,
              options,
            });
            return { data: { path }, error: null };
          },
          async createSignedUrl(path, expiresIn, options = {}) {
            signedUrlCalls.push({ bucket, path, expiresIn, options });
            const dl = options?.download ? '&download=1' : '';
            return {
              data: {
                signedUrl: `https://storage.creativerushai.test/${bucket}/${path}?exp=${expiresIn}${dl}`,
              },
              error: null,
            };
          },
        };
      },
    },
  };
}

function makeMcpRpcRequest(body, { token = null, method = 'POST' } = {}) {
  const headers = new Headers();
  if (method === 'POST') headers.set('content-type', 'application/json');
  if (token) headers.set('authorization', `Bearer ${token}`);
  return new Request('https://creativerushai.com/api/mcp', {
    method,
    headers,
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
}

async function callMcpTool(name, args, { token = null, db = null, env = {}, fetchImpl = fetch } = {}) {
  const req = makeMcpRpcRequest(
    {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name, arguments: args },
    },
    { token },
  );
  const res = await handleMcpRequest({ request: req, env }, { db, fetchImpl });
  const json = await res.json();
  return { status: res.status, headers: res.headers, body: json };
}

// ---------------------------------------------------------------------------
// 1. API Token Generation, Hashing, Masking & CRUD Tests
// ---------------------------------------------------------------------------

test('API token utilities: cr_live_ format, deterministic SHA-256 hex digest, and masking', async () => {
  const t1 = generateApiToken();
  const t2 = generateApiToken();

  assert.match(t1, /^cr_live_[0-9a-f]{64}$/);
  assert.match(t2, /^cr_live_[0-9a-f]{64}$/);
  assert.notEqual(t1, t2);
  assert.equal(t1.startsWith(TOKEN_PREFIX), true);

  const h1a = await hashApiToken(t1);
  const h1b = await hashApiToken(t1);
  const h2 = await hashApiToken(t2);

  assert.match(h1a, /^[0-9a-f]{64}$/);
  assert.equal(h1a, h1b);
  assert.notEqual(h1a, h2);

  // Known SHA-256 test vector ("abc")
  assert.equal(
    await hashApiToken('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );

  const prefix = extractTokenPrefix(t1);
  assert.equal(prefix.length, TOKEN_PREFIX.length + 4);
  assert.equal(maskToken(prefix), `${prefix}...`);
  assert.equal(maskToken('cr_live_a1b2'), 'cr_live_a1b2...');
  assert.equal(maskToken('cr_live_a1b2...'), 'cr_live_a1b2...');
  assert.equal(maskToken(t1), `${prefix}...`);
});

test('/api/tokens CRUD lifecycle: create, list (no hashes), max-10 cap, authenticateBearer, revoke', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const jwt = 'supabase-jwt-valid';
  const db = createMockSupabase({
    jwtUsers: { [jwt]: { id: userId, email: 'founder@brand.mx' } },
  });

  // Unauthenticated GET fails with 401
  const unauthRes = await handleTokensRequest(
    { request: new Request('https://creativerushai.com/api/tokens', { method: 'GET' }), env: {} },
    { db },
  );
  assert.equal(unauthRes.status, 401);

  // POST creates new token with Supabase JWT
  const createRes = await handleTokensRequest(
    {
      request: new Request('https://creativerushai.com/api/tokens', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${jwt}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Claude Desktop Prod', scopes: ['mcp', 'ads'] }),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.match(created.token, /^cr_live_[0-9a-f]{64}$/);
  assert.equal(created.record.name, 'Claude Desktop Prod');
  assert.deepEqual(created.record.scopes, ['mcp', 'ads']);
  assert.match(created.warning, /no se volver/i);

  // Raw token is NEVER stored in DB — only SHA-256 hash
  assert.equal(db.tables.api_tokens.length, 1);
  const storedRow = db.tables.api_tokens[0];
  assert.equal(storedRow.token_hash, await hashApiToken(created.token));
  assert.notEqual(storedRow.token_hash, created.token);
  assert.equal(JSON.stringify(storedRow).includes(created.token), false);

  // authenticateBearer resolves cr_live_ token and touches last_used_at
  const waitPromises = [];
  const auth = await authenticateBearer(
    new Request('https://creativerushai.com/api/mcp', {
      headers: { authorization: `Bearer ${created.token}` },
    }),
    {},
    { db, waitUntil: (p) => waitPromises.push(p) },
  );
  await Promise.all(waitPromises);
  assert.equal(auth?.authType, 'api_token');
  assert.equal(auth?.user?.id, userId);
  assert.equal(auth?.tokenId, created.record.id);
  assert.ok(db.tables.api_tokens[0].last_used_at);

  // GET /api/tokens works with the created cr_live_ token and NEVER returns token_hash
  const listRes = await handleTokensRequest(
    {
      request: new Request('https://creativerushai.com/api/tokens', {
        method: 'GET',
        headers: { authorization: `Bearer ${created.token}` },
      }),
      env: {},
    },
    { db },
  );
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.equal(listed.ok, true);
  assert.equal(listed.tokens.length, 1);
  assert.equal(listed.tokens[0].id, created.record.id);
  assert.equal(listed.tokens[0].prefix, created.record.prefix);
  assert.equal('token_hash' in listed.tokens[0], false);
  assert.equal('tokenHash' in listed.tokens[0], false);

  // Max 10 active tokens enforced
  for (let i = 1; i < MAX_ACTIVE_TOKENS; i += 1) {
    const r = await handleTokensRequest(
      {
        request: new Request('https://creativerushai.com/api/tokens', {
          method: 'POST',
          headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
          body: JSON.stringify({ name: `Token ${i + 1}` }),
        }),
        env: {},
      },
      { db },
    );
    assert.equal(r.status, 201);
  }
  const overLimitRes = await handleTokensRequest(
    {
      request: new Request('https://creativerushai.com/api/tokens', {
        method: 'POST',
        headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Token 11' }),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(overLimitRes.status, 429);

  // DELETE /api/tokens?id=<uuid> revokes the token
  const delRes = await handleTokensRequest(
    {
      request: new Request(`https://creativerushai.com/api/tokens?id=${created.record.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${jwt}` },
      }),
      env: {},
    },
    { db },
  );
  assert.equal(delRes.status, 200);
  const deleted = await delRes.json();
  assert.equal(deleted.ok, true);
  assert.equal(deleted.id, created.record.id);
  assert.ok(deleted.revokedAt);

  // Revoked token is immediately rejected by authenticateBearer
  const revokedAuth = await authenticateBearer(
    new Request('https://creativerushai.com/api/mcp', {
      headers: { authorization: `Bearer ${created.token}` },
    }),
    {},
    { db },
  );
  assert.equal(revokedAuth, null);

  // Fallback to Supabase JWT works cleanly
  const jwtAuth = await authenticateBearer(
    new Request('https://creativerushai.com/api/mcp', {
      headers: { authorization: `Bearer ${jwt}` },
    }),
    {},
    { db },
  );
  assert.equal(jwtAuth?.authType, 'supabase_jwt');
  assert.equal(jwtAuth?.user?.id, userId);
});

// ---------------------------------------------------------------------------
// 2. MCP Discovery, CORS, Lifecycle & Schema Validation Tests
// ---------------------------------------------------------------------------

test('MCP GET discovery, OPTIONS CORS preflight, initialize, ping, notifications/initialized, tools/list', async () => {
  // OPTIONS CORS
  const optRes = await handleMcpRequest({
    request: new Request('https://creativerushai.com/api/mcp', { method: 'OPTIONS' }),
    env: {},
  });
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');
  assert.match(optRes.headers.get('access-control-allow-methods') || '', /POST/);
  assert.match(optRes.headers.get('access-control-allow-headers') || '', /Mcp-Session-Id/);

  // GET discovery
  const getRes = await handleMcpRequest({
    request: new Request('https://creativerushai.com/api/mcp', { method: 'GET' }),
    env: {},
  });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('access-control-allow-origin'), '*');
  const discovery = await getRes.json();
  assert.equal(discovery.ok, true);
  assert.equal(discovery.name, MCP_SERVER_NAME);
  assert.equal(discovery.version, MCP_SERVER_VERSION);
  assert.equal(discovery.protocol, 'mcp-streamable-http');
  assert.equal(discovery.endpoint, 'https://creativerushai.com/api/mcp');
  assert.equal(discovery.tools.length, 7);

  // initialize (no auth required)
  const initRes = await handleMcpRequest({
    request: makeMcpRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    env: {},
  });
  assert.equal(initRes.status, 200);
  const initBody = await initRes.json();
  assert.equal(initBody.jsonrpc, '2.0');
  assert.equal(initBody.id, 1);
  assert.equal(initBody.result.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.deepEqual(initBody.result.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(initBody.result.serverInfo, { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });

  // notifications/initialized (no auth required)
  const notifRes = await handleMcpRequest({
    request: makeMcpRpcRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    env: {},
  });
  assert.equal(notifRes.status, 202);

  // ping (no auth required)
  const pingRes = await handleMcpRequest({
    request: makeMcpRpcRequest({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    env: {},
  });
  assert.equal(pingRes.status, 200);
  const pingBody = await pingRes.json();
  assert.deepEqual(pingBody.result, {});

  // tools/list (no auth required) — verifies exact 7 laser-focused tools & valid JSON Schemas
  const listRes = await handleMcpRequest({
    request: makeMcpRpcRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    env: {},
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  const tools = listBody.result.tools;
  assert.equal(tools.length, 7);
  const expectedNames = [
    'list_voices',
    'list_editing_styles',
    'list_ad_formats',
    'get_account_balance',
    'create_ad_preview',
    'render_ad_video',
    'get_production_status',
  ];
  assert.deepEqual(tools.map((t) => t.name), expectedNames);
  assert.equal(tools.some((t) => t.name === 'inspect_website'), false);
  assert.equal(tools.some((t) => t.name === 'resolve_reference_url'), false);
  assert.equal(tools.some((t) => t.name === 'estimate_ad_route'), false);
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 20);
    assert.equal(tool.inputSchema?.type, 'object');
    assert.equal(typeof tool.inputSchema?.properties, 'object');
    if (tool.inputSchema.required) {
      assert.ok(Array.isArray(tool.inputSchema.required));
      for (const reqField of tool.inputSchema.required) {
        assert.ok(reqField in tool.inputSchema.properties, `Missing property "${reqField}" in ${tool.name}`);
      }
    }
  }
  assert.equal(MCP_TOOLS.length, 7);

  // Removed legacy tools are rejected as unknown tools (-32602)
  for (const removedName of ['inspect_website', 'resolve_reference_url', 'estimate_ad_route']) {
    const removedRes = await callMcpTool(removedName, {});
    assert.equal(removedRes.body.error.code, JSONRPC_ERRORS.INVALID_PARAMS, `${removedName} must not be exposed`);
  }

  // Error handling: unknown method (-32601), unknown tool (-32602), parse error (-32700)
  const unknownMethodRes = await handleMcpRequest({
    request: makeMcpRpcRequest({ jsonrpc: '2.0', id: 4, method: 'foo/bar' }),
    env: {},
  });
  assert.equal((await unknownMethodRes.json()).error.code, JSONRPC_ERRORS.METHOD_NOT_FOUND);

  const unknownTool = await callMcpTool('does_not_exist', {});
  assert.equal(unknownTool.body.error.code, JSONRPC_ERRORS.INVALID_PARAMS);

  const badJsonRes = await handleMcpRequest({
    request: makeMcpRpcRequest('{not-valid-json'),
    env: {},
  });
  assert.equal(badJsonRes.status, 400);
  assert.equal((await badJsonRes.json()).error.code, JSONRPC_ERRORS.PARSE_ERROR);
});

// ---------------------------------------------------------------------------
// 3. Public MCP Tools End-to-End (No Auth Required)
// ---------------------------------------------------------------------------

test('Public tools (list_voices, list_editing_styles, list_ad_formats) succeed without auth', async () => {
  // 1. list_voices
  const voicesRes = await callMcpTool('list_voices', {});
  assert.equal(voicesRes.status, 200);
  assert.equal(voicesRes.body.result.isError, false);
  const voicesData = JSON.parse(voicesRes.body.result.content[0].text);
  assert.equal(voicesData.ok, true);
  assert.equal(voicesData.count, 6);
  assert.equal(voicesData.voices.length, 6);

  // Filtered list_voices
  const filteredVoicesRes = await callMcpTool('list_voices', { tag: 'salud' });
  const filteredVoices = JSON.parse(filteredVoicesRes.body.result.content[0].text);
  assert.ok(filteredVoices.count >= 1 && filteredVoices.count < 6);

  // 2. list_editing_styles
  const stylesRes = await callMcpTool('list_editing_styles', {});
  assert.equal(stylesRes.status, 200);
  const stylesData = JSON.parse(stylesRes.body.result.content[0].text);
  assert.equal(stylesData.ok, true);
  assert.equal(stylesData.count, 8);
  assert.equal(stylesData.editingStyles.length, 8);
  assert.ok(stylesData.editingStyles.some((s) => s.id === 'hormozi_bold'));
  assert.ok(Array.isArray(stylesData.styleModules) && stylesData.styleModules.length >= 6);

  // 3. list_ad_formats (all 24 proven e-commerce & Meta Ad Library formats + filtering)
  assert.equal(AD_FORMATS.length, 24);
  assert.equal(Object.isFrozen(AD_FORMATS), true);
  assert.equal(getAdFormatById('skeleton_bathroom_hook')?.recommendedEditingStyle, 'hormozi_bold');
  assert.equal(getAdFormatById('us_vs_them_split')?.recommendedEditingStyle, 'split_comparison');
  assert.equal(getAdFormatById('does_not_exist'), null);

  const formatsRes = await callMcpTool('list_ad_formats', {});
  assert.equal(formatsRes.status, 200);
  assert.equal(formatsRes.body.result.isError, false);
  const formatsData = JSON.parse(formatsRes.body.result.content[0].text);
  assert.equal(formatsData.ok, true);
  assert.equal(formatsData.count, 24);
  assert.equal(formatsData.formats.length, 24);

  const coreFormatIds = [
    'skeleton_bathroom_hook',
    'warehouse_gloved_unboxing',
    'hospital_medical_drama',
    'whiteboard_2d_explainer',
    'dark_authority_monologue',
    'podcast_studio_clip',
    'low_angle_temptation_pov',
    'biocgi_internal_mechanism',
    'slice_of_life_skit',
    'kitchen_science_demo',
    'kitchen_ingredient_educator',
    'pixar_mascot_battle',
    'golden_hour_editorial_hero',
    'ugc_pas_confession',
    'us_vs_them_split',
    'three_reasons_listicle',
    'tiktok_comment_reply',
    'founder_story_bts',
    'before_after_proof',
    'unboxing_first_reaction',
    'street_vox_pop_test',
    'myth_buster_contrarian',
    'green_screen_reaction',
    'asmr_sensory_macro',
  ];
  assert.deepEqual(formatsData.formats.map((f) => f.id), coreFormatIds);

  // Filter by hasProduct: true
  const productFormatsRes = await callMcpTool('list_ad_formats', { hasProduct: true });
  const productFormats = JSON.parse(productFormatsRes.body.result.content[0].text);
  assert.equal(productFormats.count, AD_FORMATS.filter((f) => f.hasProduct).length);
  assert.equal(productFormats.formats.every((f) => f.hasProduct === true), true);

  // Filter by category: 'authority' (2 formats)
  const authorityRes = await callMcpTool('list_ad_formats', { category: 'authority' });
  const authorityData = JSON.parse(authorityRes.body.result.content[0].text);
  assert.equal(authorityData.count, 2);
  assert.deepEqual(authorityData.formats.map((f) => f.id), [
    'dark_authority_monologue',
    'podcast_studio_clip',
  ]);

  // Direct helper check with combined filters
  assert.equal(listAdFormats({ category: 'educational', hasProduct: true }).length, 1);
});

// ---------------------------------------------------------------------------
// 4. Protected MCP Tools: Auth Rejection & Full End-to-End Flow
// ---------------------------------------------------------------------------

test('Protected tools reject missing and revoked tokens with JSON-RPC -32001', async () => {
  const userId = '22222222-2222-4222-8222-222222222222';
  const revokedToken = generateApiToken();
  const db = createMockSupabase({
    initialTables: {
      api_tokens: [
        {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          user_id: userId,
          name: 'Old Token',
          token_prefix: extractTokenPrefix(revokedToken),
          token_hash: await hashApiToken(revokedToken),
          scopes: ['mcp', 'cli', 'ads'],
          revoked_at: '2026-12-01T00:00:00.000Z',
          created_at: '2026-11-01T00:00:00.000Z',
        },
      ],
    },
  });

  const protectedToolCalls = [
    ['get_account_balance', {}],
    ['create_ad_preview', { brief: 'Suplemento de magnesio para dormir mejor' }],
    ['render_ad_video', { projectId: '33333333-3333-4333-8333-333333333333' }],
    ['get_production_status', { projectId: '33333333-3333-4333-8333-333333333333' }],
  ];

  for (const [toolName, args] of protectedToolCalls) {
    // Missing token
    const missingRes = await callMcpTool(toolName, args, { db });
    assert.equal(missingRes.status, 401, `${toolName} should return 401 without token`);
    assert.equal(missingRes.body.error.code, JSONRPC_ERRORS.UNAUTHORIZED);
    assert.match(missingRes.body.error.message, /cr_live_/);
    assert.match(missingRes.body.error.message, /creativerushai\.com\/mcp|\/api\/tokens/);

    // Revoked token
    const revokedRes = await callMcpTool(toolName, args, { token: revokedToken, db });
    assert.equal(revokedRes.status, 401, `${toolName} should return 401 with revoked token`);
    assert.equal(revokedRes.body.error.code, JSONRPC_ERRORS.UNAUTHORIZED);
  }
});

test('Protected tools succeed end-to-end with valid cr_live_ token: balance, adFormatId preview defaults, preview, render, status', async () => {
  const userId = '44444444-4444-4444-8444-444444444444';
  const activeToken = generateApiToken();
  const modalDispatches = [];

  const db = createMockSupabase({
    initialTables: {
      api_tokens: [
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          user_id: userId,
          name: 'Cursor MCP',
          token_prefix: extractTokenPrefix(activeToken),
          token_hash: await hashApiToken(activeToken),
          scopes: ['mcp', 'cli', 'ads'],
          revoked_at: null,
          created_at: '2026-12-07T00:00:00.000Z',
        },
      ],
      credit_balances: [
        {
          user_id: userId,
          video_seconds: 180,
          seconds_plan: true,
          voice_clones_quota: 2,
        },
      ],
      video_seconds_reservations: [
        {
          user_id: userId,
          status: 'held',
          reserved_seconds: 30,
        },
      ],
    },
    rpcHandlers: {
      studio_production_start(args, tables) {
        const prod = {
          id: args.p_id,
          project_id: args.p_project,
          user_id: args.p_user,
          status: 'queued',
          stage: 'clips',
          steps: {},
          error_code: null,
          created_at: new Date().toISOString(),
        };
        tables.studio_productions.push(prod);
        return { data: prod, error: null };
      },
    },
  });

  const env = {
    PRODUCTION_ENABLED: 'true',
    MODAL_ORCHESTRATOR_URL: 'https://modal.creativerushai.test/dispatch',
    MODAL_WORKER_SECRET: 'test-modal-secret',
    MODAL_PROXY_KEY: 'wk-test',
    MODAL_PROXY_SECRET: 'ws-test',
  };

  const mockFetch = async (url, init = {}) => {
    const href = String(url);

    // Modal orchestrator dispatch
    if (href === env.MODAL_ORCHESTRATOR_URL) {
      const payload = JSON.parse(init.body);
      modalDispatches.push({ payload, headers: init.headers });
      return new Response(
        JSON.stringify({
          ok: true,
          queued: true,
          action: payload.action,
          callId: `fc-${payload.action}-${String(modalDispatches.length).padStart(3, '0')}`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    return new Response('Not found', { status: 404 });
  };

  // 1. get_account_balance
  const balRes = await callMcpTool('get_account_balance', {}, { token: activeToken, db, env, fetchImpl: mockFetch });
  assert.equal(balRes.status, 200);
  const bal = JSON.parse(balRes.body.result.content[0].text);
  assert.equal(bal.ok, true);
  assert.equal(bal.videoSeconds.available, 180);
  assert.equal(bal.videoSeconds.reserved, 30);
  assert.equal(bal.voiceClonesQuota, 2);
  assert.deepEqual(bal.recentProjects, []);

  // 2. create_ad_preview with adFormatId resolves recommended defaults when voiceId/editingStyleId omitted
  const formatPrevRes = await callMcpTool(
    'create_ad_preview',
    {
      brief: 'Empaque ASMR en bodega para café de especialidad en grano.',
      adFormatId: 'warehouse_gloved_unboxing',
    },
    { token: activeToken, db, env, fetchImpl: mockFetch },
  );
  assert.equal(formatPrevRes.status, 200);
  const formatPrev = JSON.parse(formatPrevRes.body.result.content[0].text);
  assert.equal(formatPrev.ok, true);
  assert.equal(formatPrev.adFormatId, 'warehouse_gloved_unboxing');
  assert.equal(formatPrev.editingStyleId, 'dynamic_product_promo');
  assert.equal(formatPrev.voiceId, 'latam_explicadora_pro');
  assert.equal(formatPrev.styleModule, 'producto_pro');
  assert.equal(modalDispatches[0].payload.adFormatId, 'warehouse_gloved_unboxing');
  assert.equal(modalDispatches[0].payload.editingStyleId, 'dynamic_product_promo');
  assert.equal(modalDispatches[0].payload.voiceId, 'latam_explicadora_pro');

  // Invalid adFormatId returns JSON-RPC INVALID_PARAMS (-32602)
  const badFormatRes = await callMcpTool(
    'create_ad_preview',
    { brief: 'Test', adFormatId: 'nonexistent_format' },
    { token: activeToken, db, env, fetchImpl: mockFetch },
  );
  assert.equal(badFormatRes.body.error.code, JSONRPC_ERRORS.INVALID_PARAMS);

  // 3. create_ad_preview (with AI-authored presetScenes + hookBanner + explicit overrides over adFormatId)
  const prevRes = await callMcpTool(
    'create_ad_preview',
    {
      brief: 'Anuncio UGC de Magnesio Pro Nocturno para dormir sin despertar cansado.',
      adFormatId: 'golden_hour_editorial_hero',
      voiceId: 'latam_ugc_chica_mx',
      editingStyleId: 'hormozi_bold',
      styleModule: 'ugc_realista',
      aspectRatio: '9:16',
      targetSeconds: 30,
      hookBanner: '¿DESPIERTAS CANSADO?',
      presetScenes: [
        { text: '¿Duermes 8 horas pero sigues agotado?', imagePrompt: 'Tired woman in morning bedroom', isProduct: false },
        { text: 'Probé Magnesio Pro Nocturno y cambió mis mañanas.', imagePrompt: 'Holding Magnesio Pro bottle', isProduct: true },
      ],
    },
    { token: activeToken, db, env, fetchImpl: mockFetch },
  );
  assert.equal(prevRes.status, 200);
  const prev = JSON.parse(prevRes.body.result.content[0].text);
  assert.equal(prev.ok, true);
  assert.equal(prev.status, 'preparing_preview');
  assert.equal(prev.callId, 'fc-prepare_preview-002');
  assert.equal(prev.dispatched, true);
  assert.equal(prev.usedPresetScenes, true);
  assert.equal(prev.editingStyleId, 'hormozi_bold');
  assert.equal(prev.adFormatId, 'golden_hour_editorial_hero');
  assert.equal(modalDispatches.length, 2);
  assert.equal(modalDispatches[1].payload.action, 'prepare_preview');
  assert.equal(modalDispatches[1].payload.editingStyleId, 'hormozi_bold');
  assert.equal(modalDispatches[1].payload.presetScenes.length, 2);
  assert.equal(modalDispatches[1].headers['Modal-Key'], 'wk-test');

  // Simulate Modal worker completing prepare_preview (`awaiting_approval` status)
  const projRow = db.tables.studio_projects.find((p) => p.id === prev.projectId);
  projRow.data.storyboardPreview = {
    ...projRow.data.storyboardPreview,
    status: 'awaiting_approval',
    totalDuration: 12,
    audioPath: `${userId}/previews/${prev.projectId}/narration.wav`,
    scenes: [
      { id: 's1', text: '¿Duermes 8 horas pero sigues agotado?', duration: 6, imagePath: `${userId}/previews/${prev.projectId}/s01.jpg` },
      { id: 's2', text: 'Probé Magnesio Pro Nocturno y cambió mis mañanas.', duration: 6, isProduct: true, imagePath: `${userId}/previews/${prev.projectId}/s02.jpg` },
    ],
  };

  // 4. render_ad_video
  const renderRes = await callMcpTool(
    'render_ad_video',
    { projectId: prev.projectId },
    { token: activeToken, db, env, fetchImpl: mockFetch },
  );
  assert.equal(renderRes.status, 200);
  const rendered = JSON.parse(renderRes.body.result.content[0].text);
  assert.equal(rendered.ok, true);
  assert.equal(rendered.projectId, prev.projectId);
  assert.equal(rendered.status, 'queued');
  assert.equal(rendered.callId, 'fc-render_final-003');
  assert.equal(rendered.reservedSeconds, 12);
  assert.equal(db.rpcCalls.length, 1);
  assert.equal(db.rpcCalls[0].name, 'studio_production_start');
  assert.equal(modalDispatches.length, 3);
  assert.equal(modalDispatches[2].payload.action, 'render_final');
  assert.equal(modalDispatches[2].payload.productionId, rendered.productionId);

  // 5. get_production_status when production succeeds -> 1-hour (3600s) signed downloadUrl
  const renderId = '55555555-5555-4555-8555-555555555555';
  const prodRow = db.tables.studio_productions.find((p) => p.id === rendered.productionId);
  prodRow.status = 'succeeded';
  prodRow.stage = 'done';
  prodRow.steps = { render: { status: 'done', result: { id: renderId, verdict: 'pass' } } };
  db.tables.studio_renders.push({
    id: renderId,
    project_id: prev.projectId,
    production_id: rendered.productionId,
    user_id: userId,
    status: 'succeeded',
    quality_status: 'passed',
    result_path: `${userId}/renders/${renderId}/final.mp4`,
    created_at: new Date().toISOString(),
  });

  const statusRes = await callMcpTool(
    'get_production_status',
    { productionId: rendered.productionId },
    { token: activeToken, db, env, fetchImpl: mockFetch },
  );
  assert.equal(statusRes.status, 200);
  const statusData = JSON.parse(statusRes.body.result.content[0].text);
  assert.equal(statusData.ok, true);
  assert.equal(statusData.status, 'succeeded');
  assert.equal(statusData.production.id, rendered.productionId);
  assert.equal(statusData.downloadUrlExpiresInSeconds, SIGNED_DOWNLOAD_TTL_SECONDS);
  assert.match(statusData.downloadUrl, /exp=3600&download=1$/);
  assert.ok(
    db.signedUrlCalls.some(
      (c) =>
        c.bucket === 'studio-media' &&
        c.path === `${userId}/renders/${renderId}/final.mp4` &&
        c.expiresIn === 3600 &&
        c.options?.download === true,
    ),
  );
});

// ---------------------------------------------------------------------------
// 5. POST /api/upload — Authenticated Binary & Multipart Upload Tests
// ---------------------------------------------------------------------------

function makeSampleBytes(kind) {
  switch (kind) {
    case 'jpeg':
      return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    case 'png':
      return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    case 'webp': {
      const b = new Uint8Array(16);
      b.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
      b.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
      return b;
    }
    case 'mp4': {
      const b = new Uint8Array(16);
      b.set([0x00, 0x00, 0x00, 0x10], 0);
      b.set([0x66, 0x74, 0x79, 0x70], 4); // ftyp
      b.set([0x69, 0x73, 0x6f, 0x6d], 8); // isom
      return b;
    }
    case 'wav': {
      const b = new Uint8Array(16);
      b.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
      b.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
      return b;
    }
    case 'mp3':
      return new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]); // ID3
    default:
      return new Uint8Array([0x00, 0x01, 0x02, 0x03]);
  }
}

test('POST /api/upload: valid JPEG, MP4 (raw + multipart), WAV, MP3 uploads with cr_live_ token and Supabase JWT', async () => {
  const userId = '66666666-6666-4666-8666-666666666666';
  const activeToken = generateApiToken();
  const jwt = 'supabase-jwt-upload';
  const db = createMockSupabase({
    jwtUsers: { [jwt]: { id: userId, email: 'creator@brand.mx' } },
    initialTables: {
      api_tokens: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          user_id: userId,
          name: 'Upload CLI Token',
          token_prefix: extractTokenPrefix(activeToken),
          token_hash: await hashApiToken(activeToken),
          scopes: ['mcp', 'cli', 'ads'],
          revoked_at: null,
          created_at: '2026-12-07T00:00:00.000Z',
        },
      ],
    },
  });

  // OPTIONS CORS preflight
  const optRes = await handleUploadRequest(
    { request: new Request('https://creativerushai.com/api/upload', { method: 'OPTIONS' }), env: {} },
    { db },
  );
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');
  assert.match(optRes.headers.get('access-control-allow-methods') || '', /POST/);

  // Non-POST rejected with 405
  const getRes = await handleUploadRequest(
    { request: new Request('https://creativerushai.com/api/upload', { method: 'GET' }), env: {} },
    { db },
  );
  assert.equal(getRes.status, 405);

  // 1. Valid raw JPEG upload with cr_live_ token
  const jpegBytes = makeSampleBytes('jpeg');
  const jpegRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'image/jpeg',
        },
        body: jpegBytes,
      }),
      env: {},
    },
    { db },
  );
  assert.equal(jpegRes.status, 201);
  const jpegBody = await jpegRes.json();
  assert.equal(jpegBody.ok, true);
  assert.equal(jpegBody.kind, 'image');
  assert.equal(jpegBody.bucket, 'generation-references');
  assert.equal(jpegBody.mimeType, 'image/jpeg');
  assert.equal(jpegBody.sizeBytes, jpegBytes.length);
  assert.equal(jpegBody.storagePath, `${userId}/uploads/${jpegBody.uploadId}.jpg`);

  // 2. Valid raw MP4 upload with cr_live_ token
  const mp4Bytes = makeSampleBytes('mp4');
  const mp4Res = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'video/mp4',
        },
        body: mp4Bytes,
      }),
      env: {},
    },
    { db },
  );
  assert.equal(mp4Res.status, 201);
  const mp4Body = await mp4Res.json();
  assert.equal(mp4Body.ok, true);
  assert.equal(mp4Body.kind, 'video');
  assert.equal(mp4Body.bucket, 'generation-references');
  assert.equal(mp4Body.mimeType, 'video/mp4');
  assert.equal(mp4Body.sizeBytes, mp4Bytes.length);
  assert.equal(mp4Body.storagePath, `${userId}/uploads/${mp4Body.uploadId}.mp4`);

  // 3. Valid WAV upload with cr_live_ token -> studio-media at ${userId}/voices/${uploadId}.wav
  const wavBytes = makeSampleBytes('wav');
  const wavRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'audio/wav',
        },
        body: wavBytes,
      }),
      env: {},
    },
    { db },
  );
  assert.equal(wavRes.status, 201);
  const wavBody = await wavRes.json();
  assert.equal(wavBody.ok, true);
  assert.equal(wavBody.kind, 'audio');
  assert.equal(wavBody.bucket, 'studio-media');
  assert.equal(wavBody.mimeType, 'audio/wav');
  assert.equal(wavBody.sizeBytes, wavBytes.length);
  assert.equal(wavBody.storagePath, `${userId}/voices/${wavBody.uploadId}.wav`);

  // 4. Valid multipart/form-data upload with Supabase JWT
  const form = new FormData();
  form.set('file', new File([makeSampleBytes('mp3')], 'voice-sample.mp3', { type: 'audio/mpeg' }));
  const mpRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${jwt}` },
        body: form,
      }),
      env: {},
    },
    { db },
  );
  assert.equal(mpRes.status, 201);
  const mpBody = await mpRes.json();
  assert.equal(mpBody.ok, true);
  assert.equal(mpBody.kind, 'audio');
  assert.equal(mpBody.bucket, 'studio-media');
  assert.equal(mpBody.mimeType, 'audio/mpeg');
  assert.equal(mpBody.storagePath, `${userId}/voices/${mpBody.uploadId}.mp3`);

  assert.equal(db.uploadCalls.length, 4);
});

test('POST /api/upload: rejects unauthenticated (401), magic-byte spoofs (400), and size cap violations (413)', async () => {
  const userId = '77777777-7777-4777-8777-777777777777';
  const activeToken = generateApiToken();
  const db = createMockSupabase({
    initialTables: {
      api_tokens: [
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          user_id: userId,
          name: 'Upload Security Token',
          token_prefix: extractTokenPrefix(activeToken),
          token_hash: await hashApiToken(activeToken),
          scopes: ['mcp', 'cli', 'ads'],
          revoked_at: null,
          created_at: '2026-12-07T00:00:00.000Z',
        },
      ],
    },
  });

  // 1. Unauthenticated -> 401
  const unauthRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: { 'content-type': 'image/jpeg' },
        body: makeSampleBytes('jpeg'),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(unauthRes.status, 401);
  assert.equal((await unauthRes.json()).code, 'UNAUTHORIZED');

  // 2. Spoofed JPEG (plain HTML/text bytes claiming image/jpeg) -> 400 UNSUPPORTED_MEDIA_TYPE
  const spoofJpegRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'image/jpeg',
        },
        body: new TextEncoder().encode('<html>not a real jpeg</html>'),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(spoofJpegRes.status, 400);
  assert.equal((await spoofJpegRes.json()).code, 'UNSUPPORTED_MEDIA_TYPE');

  // 3. Spoofed MIME mismatch (PNG bytes claiming image/jpeg) -> 400 UNSUPPORTED_MEDIA_TYPE
  const mismatchRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'image/jpeg',
        },
        body: makeSampleBytes('png'),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(mismatchRes.status, 400);
  assert.equal((await mismatchRes.json()).code, 'UNSUPPORTED_MEDIA_TYPE');

  // 4. Spoofed MP4 (missing ftyp box) -> 400 UNSUPPORTED_MEDIA_TYPE
  const spoofMp4Res = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'video/mp4',
        },
        body: new Uint8Array([0x00, 0x00, 0x00, 0x10, 0x66, 0x61, 0x6b, 0x65, 0x00, 0x00, 0x00, 0x00]),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(spoofMp4Res.status, 400);
  assert.equal((await spoofMp4Res.json()).code, 'UNSUPPORTED_MEDIA_TYPE');

  // 5. Spoofed multipart payload -> 400 UNSUPPORTED_MEDIA_TYPE
  const badForm = new FormData();
  badForm.set('file', new File(['definitely not wav'], 'fake.wav', { type: 'audio/wav' }));
  const spoofMultipartRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${activeToken}` },
        body: badForm,
      }),
      env: {},
    },
    { db },
  );
  assert.equal(spoofMultipartRes.status, 400);
  assert.equal((await spoofMultipartRes.json()).code, 'UNSUPPORTED_MEDIA_TYPE');

  // 6. Size cap rejection: image > 10 MB (actual oversized payload) -> 413 PAYLOAD_TOO_LARGE
  const oversizedImage = new Uint8Array(UPLOAD_SIZE_LIMITS.image + 16);
  oversizedImage.set([0xff, 0xd8, 0xff, 0xe0], 0);
  const bigImgRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'image/jpeg',
        },
        body: oversizedImage,
      }),
      env: {},
    },
    { db },
  );
  assert.equal(bigImgRes.status, 413);
  assert.equal((await bigImgRes.json()).code, 'PAYLOAD_TOO_LARGE');

  // 7. Size cap rejection via Content-Length: audio > 15 MB & video > 60 MB -> 413 PAYLOAD_TOO_LARGE
  const bigAudioRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'audio/wav',
          'content-length': String(UPLOAD_SIZE_LIMITS.audio + 1),
        },
        body: makeSampleBytes('wav'),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(bigAudioRes.status, 413);
  assert.equal((await bigAudioRes.json()).code, 'PAYLOAD_TOO_LARGE');

  const bigVideoRes = await handleUploadRequest(
    {
      request: new Request('https://creativerushai.com/api/upload', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${activeToken}`,
          'content-type': 'video/mp4',
          'content-length': String(UPLOAD_SIZE_LIMITS.video + 1),
        },
        body: makeSampleBytes('mp4'),
      }),
      env: {},
    },
    { db },
  );
  assert.equal(bigVideoRes.status, 413);
  assert.equal((await bigVideoRes.json()).code, 'PAYLOAD_TOO_LARGE');

  // Ensure nothing was uploaded to storage for any rejected request
  assert.equal(db.uploadCalls.length, 0);
});
