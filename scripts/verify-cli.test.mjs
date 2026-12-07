import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CLI_VERSION,
  DEFAULT_API_URL,
  getConfigPath,
  redactToken,
  runCli,
} from '../cli/creativerush.mjs';
import { handleMcpRequest } from '../src/mcp-server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli', 'creativerush.mjs');
const PKG_PATH = path.join(REPO_ROOT, 'cli', 'package.json');

function makeTempDir(prefix = 'cr-cli-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBufferStream() {
  let content = '';
  return {
    write(chunk) {
      content += String(chunk);
    },
    toString() {
      return content;
    },
  };
}

function makeJsonResponse(body, { status = 200, headers = {} } = {}) {
  const headerMap = new Map(
    Object.entries({ 'content-type': 'application/json', ...headers }).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => headerMap.get(String(name).toLowerCase()) ?? null,
    },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
    async arrayBuffer() {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function makeMcpToolResult(payload, { structured = false, isError = false, id = 1 } = {}) {
  const result = structured
    ? {
        structuredContent: payload,
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        ...(isError ? { isError: true } : {}),
      }
    : {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        ...(isError ? { isError: true } : {}),
      };
  return makeJsonResponse({ jsonrpc: '2.0', id, result });
}

function createMockMcpFetch(handlers) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const method = options.method || 'GET';
    const headers = options.headers || {};
    if (method === 'GET' && handlers.__download) {
      calls.push({ url, method, headers });
      return handlers.__download(url, options);
    }
    const body = options.body ? JSON.parse(options.body) : null;
    const toolName = body?.params?.name;
    const toolArgs = body?.params?.arguments || {};
    calls.push({ url, method, headers, body, toolName, toolArgs });

    const handler = handlers[toolName];
    if (!handler) {
      throw new Error(`Unexpected MCP tool call in test: ${toolName}`);
    }
    return handler({ url, headers, body, args: toolArgs, callCount: calls.length });
  };
  return { fetchImpl, calls };
}

test('package.json metadata and executable permissions', () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  assert.equal(pkg.name, '@creativerush/cli');
  assert.equal(pkg.version, CLI_VERSION);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.bin.creativerush, './creativerush.mjs');
  assert.equal(pkg.engines.node, '>=20.0.0');
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0);

  const stat = fs.statSync(CLI_PATH);
  assert.ok((stat.mode & 0o111) !== 0, 'cli/creativerush.mjs must be executable');
});

test('--help and --version output (human & --json)', async () => {
  const outHelp = makeBufferStream();
  const errHelp = makeBufferStream();
  const helpCode = await runCli(['--help'], { stdout: outHelp, stderr: errHelp, env: {} });
  assert.equal(helpCode, 0);
  assert.match(outHelp.toString(), /creativerush <command>/);
  assert.match(outHelp.toString(), /mcp-config/);
  assert.equal(errHelp.toString(), '');

  const outVer = makeBufferStream();
  const verCode = await runCli(['--version', '--json'], { stdout: outVer, stderr: makeBufferStream(), env: {} });
  assert.equal(verCode, 0);
  const verJson = JSON.parse(outVer.toString());
  assert.equal(verJson.name, '@creativerush/cli');
  assert.equal(verJson.version, CLI_VERSION);
});

test('login saves config with strict 0600 permissions, verifies token, and logout clears it', async () => {
  const configDir = makeTempDir();
  const env = { CREATIVERUSH_CONFIG_DIR: configDir };
  const secretToken = 'cr_live_super_secret_token_9876';

  const { fetchImpl, calls } = createMockMcpFetch({
    get_account_balance: ({ headers }) => {
      assert.equal(headers.authorization, `Bearer ${secretToken}`);
      return makeMcpToolResult({
        ok: true,
        userId: 'user-123',
        videoSeconds: { available: 240, reserved: 30, enabled: true },
        voiceClonesQuota: 3,
        recentProjects: [],
      });
    },
  });

  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(
    ['login', '--token', secretToken, '--url', 'https://staging.creativerushai.com/'],
    { fetchImpl, env, stdout: out, stderr: err },
  );

  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://staging.creativerushai.com/api/mcp');
  assert.equal(calls[0].body.jsonrpc, '2.0');
  assert.equal(calls[0].body.method, 'tools/call');
  assert.equal(calls[0].toolName, 'get_account_balance');

  // Must not leak raw token in stdout
  assert.ok(!out.toString().includes(secretToken), 'raw token must never be printed');
  assert.ok(out.toString().includes(redactToken(secretToken)));
  assert.ok(out.toString().includes('240s available'));

  // Verify strict 0600 file permissions on config.json
  const configPath = getConfigPath(env);
  const stat = fs.statSync(configPath);
  assert.equal(stat.mode & 0o777, 0o600, 'config.json must have 0600 permissions');
  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(saved.token, secretToken);
  assert.equal(saved.apiUrl, 'https://staging.creativerushai.com');

  // Test balance / whoami alias
  const balOut = makeBufferStream();
  const balCode = await runCli(['whoami', '--json'], {
    fetchImpl,
    env,
    stdout: balOut,
    stderr: makeBufferStream(),
  });
  assert.equal(balCode, 0);
  const balData = JSON.parse(balOut.toString());
  assert.equal(balData.videoSeconds.available, 240);
  assert.equal(balData.videoSeconds.reserved, 30);
  assert.equal(balData.voiceClonesQuota, 3);

  const balHumanOut = makeBufferStream();
  assert.equal(
    await runCli(['balance'], {
      fetchImpl,
      env,
      stdout: balHumanOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.match(balHumanOut.toString(), /Available Video:\s+240s/);
  assert.match(balHumanOut.toString(), /Reserved Video:\s+30s/);
  assert.match(balHumanOut.toString(), /Voice Clones:\s+3 quota/);

  // Test logout
  const logoutOut = makeBufferStream();
  const logoutCode = await runCli(['logout', '--json'], {
    fetchImpl,
    env,
    stdout: logoutOut,
    stderr: makeBufferStream(),
  });
  assert.equal(logoutCode, 0);
  const logoutJson = JSON.parse(logoutOut.toString());
  assert.equal(logoutJson.loggedOut, true);
  assert.equal(logoutJson.hadToken, true);

  // After logout, balance must fail with AUTH_REQUIRED
  const unauthErr = makeBufferStream();
  const unauthCode = await runCli(['balance'], {
    fetchImpl,
    env,
    stdout: makeBufferStream(),
    stderr: unauthErr,
  });
  assert.equal(unauthCode, 1);
  assert.match(unauthErr.toString(), /AUTH_REQUIRED/);

  fs.rmSync(configDir, { recursive: true, force: true });
});

test('login --no-verify skips network call and failed verification does not save token', async () => {
  const configDir = makeTempDir();
  const env = { CREATIVERUSH_CONFIG_DIR: configDir };

  // Failed verification
  const failingFetch = async () =>
    makeJsonResponse({ error: 'Invalid API token' }, { status: 401 });
  const failErr = makeBufferStream();
  const failCode = await runCli(['login', '--token', 'cr_live_bad'], {
    fetchImpl: failingFetch,
    env,
    stdout: makeBufferStream(),
    stderr: failErr,
  });
  assert.equal(failCode, 1);
  assert.match(failErr.toString(), /UNAUTHORIZED/);
  assert.equal(fs.existsSync(getConfigPath(env)), false);

  // --no-verify succeeds without calling fetch
  let fetchCalled = false;
  const out = makeBufferStream();
  const okCode = await runCli(['login', '--token', 'cr_live_offline_9999', '--no-verify'], {
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('should not be called');
    },
    env,
    stdout: out,
    stderr: makeBufferStream(),
  });
  assert.equal(okCode, 0);
  assert.equal(fetchCalled, false);
  assert.equal(fs.statSync(getConfigPath(env)).mode & 0o777, 0o600);

  fs.rmSync(configDir, { recursive: true, force: true });
});

test('voices and styles work WITHOUT login (no Authorization header)', async () => {
  const configDir = makeTempDir();
  const env = { CREATIVERUSH_CONFIG_DIR: configDir };

  const { fetchImpl, calls } = createMockMcpFetch({
    list_voices: ({ headers, args }) => {
      assert.equal(headers.authorization, undefined);
      assert.deepEqual(args, { tag: 'ecommerce', gender: 'female' });
      return makeMcpToolResult({
        voices: [
          {
            id: 'latam_ugc_chica_mx',
            name: 'Sofía',
            gender: 'female',
            accent: 'es-MX',
            bestFor: ['ugc', 'ecommerce'],
            tone: 'Natural comercial',
          },
        ],
      });
    },
    list_editing_styles: ({ headers }) => {
      assert.equal(headers.authorization, undefined);
      const styles = [
        'hormozi_bold',
        'tiktok_ugc_clean',
        'editorial_minimal',
        'direct_response_banner',
        'clinical_trust',
        'storytelling_cinematic',
        'fast_cut_ecom',
        'dark_luxury',
      ].map((id) => ({
        presetId: id,
        name: id.replace(/_/g, ' '),
        colorLook: 'high_contrast_punch',
        pacing: { cutRhythm: 'fast_hook' },
        subtitleStyle: { position: 'middle', animation: 'pop' },
      }));
      return makeMcpToolResult({ styles }, { structured: true });
    },
  });

  const voicesOut = makeBufferStream();
  const voicesCode = await runCli(['voices', '--tag', 'ecommerce', '--gender', 'female'], {
    fetchImpl,
    env,
    stdout: voicesOut,
    stderr: makeBufferStream(),
  });
  assert.equal(voicesCode, 0);
  assert.match(voicesOut.toString(), /latam_ugc_chica_mx/);
  assert.match(voicesOut.toString(), /Sofía/);

  const stylesOut = makeBufferStream();
  const stylesCode = await runCli(['styles'], {
    fetchImpl,
    env,
    stdout: stylesOut,
    stderr: makeBufferStream(),
  });
  assert.equal(stylesCode, 0);
  assert.match(stylesOut.toString(), /hormozi_bold/);
  assert.match(stylesOut.toString(), /tiktok_ugc_clean/);
  assert.match(stylesOut.toString(), /dark_luxury/);
  assert.equal(calls.length, 2);

  fs.rmSync(configDir, { recursive: true, force: true });
});

test('inspect, ref, and route commands send exact MCP arguments and format output', async () => {
  const configDir = makeTempDir();
  const env = {
    CREATIVERUSH_CONFIG_DIR: configDir,
    CREATIVERUSH_API_TOKEN: 'cr_live_env_override_1234',
    CREATIVERUSH_API_URL: 'https://api.creativerushai.com',
  };

  const { fetchImpl, calls } = createMockMcpFetch({
    inspect_website: ({ args }) => {
      assert.deepEqual(args, { url: 'https://tiendaejemplo.mx/serum' });
      return makeMcpToolResult({
        brand: 'AuraSkin MX',
        price: 599,
        currency: 'MXN',
        benefits: ['Vitamina C 15%', 'Resultados en 14 días'],
        trustSignals: ['Envío gratis', 'Garantía 30 días'],
        promptContext: 'Serum facial antioxidante hecho en México.',
      });
    },
    resolve_reference_url: ({ args }) => {
      assert.deepEqual(args, { url: 'https://www.facebook.com/ads/library/?id=99887766' });
      return makeMcpToolResult({
        platform: 'meta_ad_library',
        adId: '99887766',
        supported: true,
        strategy: 'modal_fetcher',
      });
    },
    estimate_ad_route: ({ args }) => {
      assert.deepEqual(args, {
        category: 'ugc_face',
        batchSize: 15,
        containerWarm: false,
      });
      return makeMcpToolResult({
        provider: 'modal_h3_image',
        model: '1K',
        fallbackChain: ['nano_banana', 'modal_qwen_image'],
        unitCostMxn: 0.04,
        estimatedCostMxn: 2.32,
        estimatedLatencySeconds: 104,
      });
    },
  });

  const inspectOut = makeBufferStream();
  assert.equal(
    await runCli(['inspect', 'https://tiendaejemplo.mx/serum'], {
      fetchImpl,
      env,
      stdout: inspectOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.match(inspectOut.toString(), /AuraSkin MX/);
  assert.match(inspectOut.toString(), /599 MXN/);
  assert.match(inspectOut.toString(), /Vitamina C 15%/);
  assert.match(inspectOut.toString(), /Serum facial antioxidante/);

  const refOut = makeBufferStream();
  assert.equal(
    await runCli(['ref', 'https://www.facebook.com/ads/library/?id=99887766'], {
      fetchImpl,
      env,
      stdout: refOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.match(refOut.toString(), /meta_ad_library/);
  assert.match(refOut.toString(), /99887766/);

  const routeOut = makeBufferStream();
  assert.equal(
    await runCli(['route', '--category', 'ugc_face', '--batch', '15', '--cold'], {
      fetchImpl,
      env,
      stdout: routeOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.match(routeOut.toString(), /modal_h3_image/);
  assert.match(routeOut.toString(), /\$2\.32 MXN/);
  assert.equal(calls[0].url, 'https://api.creativerushai.com/api/mcp');

  fs.rmSync(configDir, { recursive: true, force: true });
});

test('preview --wait with --scenes-file polls until awaiting_approval and emits pure JSON with --json', async () => {
  const workDir = makeTempDir();
  const scenesPath = path.join(workDir, 'scenes.json');
  fs.writeFileSync(
    scenesPath,
    JSON.stringify([
      { index: 0, text: 'Hook inicial', visual: 'Close-up presenter' },
      { index: 1, text: 'Beneficio clave', visual: 'Product hero' },
    ]),
  );

  const env = {
    CREATIVERUSH_CONFIG_DIR: workDir,
    CREATIVERUSH_API_TOKEN: 'cr_live_preview_token_1234',
  };

  let statusPolls = 0;
  const { fetchImpl } = createMockMcpFetch({
    create_ad_preview: ({ args }) => {
      assert.equal(args.brief, 'Anuncio de colágeno 45s');
      assert.equal(args.voiceId, 'latam_ugc_chica_mx');
      assert.equal(args.editingStyleId, 'hormozi_bold');
      assert.equal(args.targetSeconds, 45);
      assert.equal(args.aspectRatio, '9:16');
      assert.equal(args.hookBanner, '¿Dolor de rodillas?');
      assert.equal(args.presetScenes.length, 2);
      return makeMcpToolResult({
        projectId: 'proj-abc-123',
        status: 'preparing',
      });
    },
    get_production_status: ({ args }) => {
      assert.equal(args.projectId, 'proj-abc-123');
      statusPolls += 1;
      if (statusPolls === 1) {
        return makeMcpToolResult({ projectId: 'proj-abc-123', status: 'preparing', stage: 'tts' });
      }
      return makeMcpToolResult({
        projectId: 'proj-abc-123',
        status: 'awaiting_approval',
        stage: 'stills_ready',
        audioUrl: 'https://cdn.creativerushai.com/audio.mp3',
        scenes: [{ index: 0 }, { index: 1 }],
      });
    },
  });

  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(
    [
      'preview',
      '--brief',
      'Anuncio de colágeno 45s',
      '--voice',
      'latam_ugc_chica_mx',
      '--style',
      'hormozi_bold',
      '--seconds',
      '45',
      '--aspect',
      '9:16',
      '--scenes-file',
      'scenes.json',
      '--hook',
      '¿Dolor de rodillas?',
      '--wait',
      '--poll-interval',
      '1',
      '--json',
    ],
    {
      fetchImpl,
      env,
      cwd: workDir,
      stdout: out,
      stderr: err,
      sleep: async () => {},
    },
  );

  assert.equal(code, 0);
  assert.equal(statusPolls, 2);
  // Progress logs go to stderr so stdout remains pure JSON
  assert.match(err.toString(), /poll #1: status=preparing/);
  assert.match(err.toString(), /poll #2: status=awaiting_approval/);
  const parsed = JSON.parse(out.toString());
  assert.equal(parsed.projectId, 'proj-abc-123');
  assert.equal(parsed.status, 'awaiting_approval');
  assert.equal(parsed.scenes.length, 2);

  fs.rmSync(workDir, { recursive: true, force: true });
});

test('render --wait --out polls until succeeded and downloads signed MP4', async () => {
  const workDir = makeTempDir();
  const env = {
    CREATIVERUSH_CONFIG_DIR: workDir,
    CREATIVERUSH_API_TOKEN: 'cr_live_render_token_5678',
  };
  const fakeMp4Bytes = Buffer.from('FTYPMP4-FAKE-VIDEO-BYTES-1234567890');
  const signedUrl = 'https://cdn.creativerushai.com/signed/final-ad.mp4?sig=xyz';

  let pollCount = 0;
  const { fetchImpl } = createMockMcpFetch({
    render_ad_video: ({ args }) => {
      assert.deepEqual(args, { projectId: 'proj-render-99' });
      return makeMcpToolResult({
        projectId: 'proj-render-99',
        productionId: 'prod-77',
        status: 'queued',
      });
    },
    get_production_status: ({ args }) => {
      assert.deepEqual(args, { projectId: 'proj-render-99', productionId: 'prod-77' });
      pollCount += 1;
      if (pollCount === 1) {
        return makeMcpToolResult({ status: 'running', stage: 'clips', completedSteps: 3 });
      }
      return makeMcpToolResult({
        status: 'succeeded',
        stage: 'done',
        downloadUrl: signedUrl,
      });
    },
    __download: (url) => {
      assert.equal(url, signedUrl);
      return makeJsonResponse(fakeMp4Bytes, {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    },
  });

  const out = makeBufferStream();
  const err = makeBufferStream();
  const code = await runCli(
    ['render', 'proj-render-99', '--wait', '--out', 'output/final.mp4', '--poll-interval', '1'],
    {
      fetchImpl,
      env,
      cwd: workDir,
      stdout: out,
      stderr: err,
      sleep: async () => {},
    },
  );

  assert.equal(code, 0);
  assert.equal(pollCount, 2);
  assert.match(out.toString(), /succeeded/);
  assert.match(out.toString(), /https:\/\/cdn\.creativerushai\.com\/signed\/final-ad\.mp4/);
  const downloadedPath = path.join(workDir, 'output', 'final.mp4');
  assert.equal(fs.existsSync(downloadedPath), true);
  assert.deepEqual(fs.readFileSync(downloadedPath), fakeMp4Bytes);

  // Also test standalone status command
  const statusOut = makeBufferStream();
  const statusCode = await runCli(['status', 'proj-render-99', '--production-id', 'prod-77'], {
    fetchImpl,
    env,
    stdout: statusOut,
    stderr: makeBufferStream(),
  });
  assert.equal(statusCode, 0);
  assert.match(statusOut.toString(), /succeeded/);

  fs.rmSync(workDir, { recursive: true, force: true });
});

test('mcp-config supports all clients and redacts token by default unless --reveal is passed', async () => {
  const configDir = makeTempDir();
  const secretToken = 'cr_live_mcp_secret_token_4242';
  const env = {
    CREATIVERUSH_CONFIG_DIR: configDir,
    CREATIVERUSH_API_TOKEN: secretToken,
  };

  // Default (claude) redacted
  const claudeOut = makeBufferStream();
  const claudeErr = makeBufferStream();
  assert.equal(
    await runCli(['mcp-config', '--client', 'claude'], {
      env,
      stdout: claudeOut,
      stderr: claudeErr,
    }),
    0,
  );
  const claudeCfg = JSON.parse(claudeOut.toString());
  assert.equal(claudeCfg.mcpServers.creativerush.url, `${DEFAULT_API_URL}/api/mcp`);
  assert.ok(!claudeOut.toString().includes(secretToken));
  assert.match(claudeCfg.mcpServers.creativerush.headers.Authorization, /Bearer cr_live_mcp_\.\.\.4242/);
  assert.match(claudeErr.toString(), /redacted/i);

  // claude-code with --reveal
  const ccOut = makeBufferStream();
  assert.equal(
    await runCli(['mcp-config', '--client', 'claude-code', '--reveal'], {
      env,
      stdout: ccOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.equal(
    ccOut.toString().trim(),
    `claude mcp add --transport http creativerush https://creativerushai.com/api/mcp --header "Authorization: Bearer ${secretToken}"`,
  );

  // cursor, chatgpt, generic
  for (const client of ['cursor', 'chatgpt', 'generic']) {
    const out = makeBufferStream();
    assert.equal(
      await runCli(['mcp-config', '--client', client, '--json'], {
        env,
        stdout: out,
        stderr: makeBufferStream(),
      }),
      0,
    );
    const parsed = JSON.parse(out.toString());
    assert.equal(parsed.client, client);
    assert.equal(parsed.redacted, true);
    assert.equal(parsed.url, 'https://creativerushai.com/api/mcp');
  }

  // No token configured -> placeholder
  const noTokOut = makeBufferStream();
  assert.equal(
    await runCli(['mcp-config', '--client', 'claude-code'], {
      env: { CREATIVERUSH_CONFIG_DIR: configDir },
      stdout: noTokOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.match(noTokOut.toString(), /cr_live_YOUR_API_TOKEN/);

  fs.rmSync(configDir, { recursive: true, force: true });
});

test('error exit codes, MCP tool errors, JSON-RPC errors, and SSE response parsing', async () => {
  const env = { CREATIVERUSH_CONFIG_DIR: makeTempDir() };

  // Unknown command -> exit 2
  const errUnknown = makeBufferStream();
  assert.equal(
    await runCli(['nonexistent-cmd'], { env, stdout: makeBufferStream(), stderr: errUnknown }),
    2,
  );
  assert.match(errUnknown.toString(), /UNKNOWN_COMMAND/);

  // Missing argument with --json -> JSON error on stderr + exit 2
  const errMissing = makeBufferStream();
  assert.equal(
    await runCli(['inspect', '--json'], { env, stdout: makeBufferStream(), stderr: errMissing }),
    2,
  );
  const parsedErr = JSON.parse(errMissing.toString());
  assert.equal(parsedErr.ok, false);
  assert.equal(parsedErr.code, 'MISSING_ARGUMENT');

  // MCP isError: true -> exit 1
  const { fetchImpl: errToolFetch } = createMockMcpFetch({
    list_voices: () => makeMcpToolResult({ code: 'RATE_LIMITED', error: 'Too many requests' }, { isError: true }),
  });
  const errTool = makeBufferStream();
  assert.equal(
    await runCli(['voices'], {
      fetchImpl: errToolFetch,
      env,
      stdout: makeBufferStream(),
      stderr: errTool,
    }),
    1,
  );
  assert.match(errTool.toString(), /RATE_LIMITED/);

  // JSON-RPC error object -> exit 1
  const rpcErrFetch = async () =>
    makeJsonResponse({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found' } });
  const errRpc = makeBufferStream();
  assert.equal(
    await runCli(['styles'], {
      fetchImpl: rpcErrFetch,
      env,
      stdout: makeBufferStream(),
      stderr: errRpc,
    }),
    1,
  );
  assert.match(errRpc.toString(), /Method not found/);

  // Streamable HTTP SSE response parsing
  const sseFetch = async () =>
    makeJsonResponse(
      `event: message\ndata: ${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ voices: [{ id: 'latam_ugc_chica_mx', name: 'Sofía' }] }) }],
        },
      })}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  const sseOut = makeBufferStream();
  assert.equal(
    await runCli(['voices', '--json'], {
      fetchImpl: sseFetch,
      env,
      stdout: sseOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.equal(JSON.parse(sseOut.toString()).voices[0].id, 'latam_ugc_chica_mx');

  fs.rmSync(env.CREATIVERUSH_CONFIG_DIR, { recursive: true, force: true });
});

test('real CLI subprocess invocation (--help and mcp-config --client claude-code)', () => {
  const helpOutput = execFileSync(process.execPath, [CLI_PATH, '--help'], {
    encoding: 'utf8',
    env: { ...process.env, CREATIVERUSH_API_TOKEN: '' },
  });
  assert.match(helpOutput, /@creativerush\/cli v1\.0\.0/);

  const configDir = makeTempDir();
  const ccOutput = execFileSync(
    process.execPath,
    [CLI_PATH, 'mcp-config', '--client', 'claude-code'],
    {
      encoding: 'utf8',
      env: { ...process.env, CREATIVERUSH_CONFIG_DIR: configDir, CREATIVERUSH_API_TOKEN: '' },
    },
  );
  assert.match(
    ccOutput,
    /^claude mcp add --transport http creativerush https:\/\/creativerushai\.com\/api\/mcp/,
  );
  fs.rmSync(configDir, { recursive: true, force: true });
});

test('end-to-end integration against real src/mcp-server.js handleMcpRequest (voices, styles, route)', async () => {
  const configDir = makeTempDir();
  const env = { CREATIVERUSH_CONFIG_DIR: configDir };
  const inProcessMcpFetch = (url, init) =>
    handleMcpRequest({
      request: new Request(url, init),
      env: {},
    });

  // 1. voices (public, no auth)
  const voicesOut = makeBufferStream();
  const voicesCode = await runCli(['voices', '--tag', 'ecommerce', '--json'], {
    fetchImpl: inProcessMcpFetch,
    env,
    stdout: voicesOut,
    stderr: makeBufferStream(),
  });
  assert.equal(voicesCode, 0);
  const voicesJson = JSON.parse(voicesOut.toString());
  assert.equal(voicesJson.ok, true);
  assert.ok(voicesJson.voices.length >= 1);
  assert.ok(voicesJson.voices.some((v) => v.id === 'latam_ugc_chica_mx'));

  // 2. styles (public, all 8 Meta Safe Zone editing styles)
  const stylesOut = makeBufferStream();
  const stylesCode = await runCli(['styles', '--json'], {
    fetchImpl: inProcessMcpFetch,
    env,
    stdout: stylesOut,
    stderr: makeBufferStream(),
  });
  assert.equal(stylesCode, 0);
  const stylesJson = JSON.parse(stylesOut.toString());
  assert.equal(stylesJson.ok, true);
  assert.equal(stylesJson.editingStyles.length, 8);

  // Also check human-readable table renders all 8 styles
  const stylesTableOut = makeBufferStream();
  assert.equal(
    await runCli(['styles'], {
      fetchImpl: inProcessMcpFetch,
      env,
      stdout: stylesTableOut,
      stderr: makeBufferStream(),
    }),
    0,
  );
  assert.match(stylesTableOut.toString(), /hormozi_bold/);
  assert.match(stylesTableOut.toString(), /tiktok_ugc_clean/);

  // 3. route --category ugc_face --batch 15 --cold
  const routeOut = makeBufferStream();
  const routeCode = await runCli(['route', '--category', 'ugc_face', '--batch', '15', '--cold'], {
    fetchImpl: inProcessMcpFetch,
    env,
    stdout: routeOut,
    stderr: makeBufferStream(),
  });
  assert.equal(routeCode, 0);
  assert.match(routeOut.toString(), /Provider:\s+modal_h3_image/);
  assert.match(routeOut.toString(), /Cost \(MXN\):\s+\$\d+\.\d{2} MXN/);

  fs.rmSync(configDir, { recursive: true, force: true });
});
