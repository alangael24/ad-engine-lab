import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeQrMatrix, renderQrSvg } from '../assets/qr-svg.js';
import {
  handleAuthorizationServerMetadata,
  handleOAuthRegister,
  handleProtectedResourceMetadata,
  isValidRedirectUri,
} from '../src/mcp-oauth.js';
import { handleMcpRequest } from '../src/mcp-server.js';

const TEST_ENV = {
  APP_URL: 'https://creativerushai.com',
  OAUTH_SIGNING_SECRET: 'unit-test-secret-0123456789abcdef',
};

test('OAuth 2.1 discovery endpoints conform to RFC 9728 and RFC 8414', async () => {
  const prRes = handleProtectedResourceMetadata({
    request: new Request('https://creativerushai.com/.well-known/oauth-protected-resource'),
    env: TEST_ENV,
  });
  assert.equal(prRes.status, 200);
  const pr = await prRes.json();
  assert.equal(pr.resource, 'https://creativerushai.com/api/mcp');
  assert.deepEqual(pr.authorization_servers, ['https://creativerushai.com']);

  const asRes = handleAuthorizationServerMetadata({
    request: new Request('https://creativerushai.com/.well-known/oauth-authorization-server'),
    env: TEST_ENV,
  });
  assert.equal(asRes.status, 200);
  const asDoc = await asRes.json();
  assert.equal(asDoc.issuer, 'https://creativerushai.com');
  assert.equal(asDoc.authorization_endpoint, 'https://creativerushai.com/oauth/authorize');
  assert.equal(asDoc.token_endpoint, 'https://creativerushai.com/oauth/token');
  assert.equal(asDoc.registration_endpoint, 'https://creativerushai.com/oauth/register');
  assert.deepEqual(asDoc.code_challenge_methods_supported, ['S256']);
});

test('Dynamic Client Registration validates redirect URIs and issues signed client_id', async () => {
  assert.equal(isValidRedirectUri('https://claude.ai/api/mcp/auth_callback'), true);
  assert.equal(isValidRedirectUri('http://127.0.0.1:43123/callback'), true);
  assert.equal(isValidRedirectUri('cursor://anysphere.cursor-mcp/callback'), true);
  assert.equal(isValidRedirectUri('http://evil.example/cb'), false);
  assert.equal(isValidRedirectUri('javascript:alert(1)'), false);

  const bad = await handleOAuthRegister({
    request: new Request('https://creativerushai.com/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] }),
    }),
    env: TEST_ENV,
  });
  assert.equal(bad.status, 400);

  const ok = await handleOAuthRegister({
    request: new Request('https://creativerushai.com/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude Desktop',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      }),
    }),
    env: TEST_ENV,
  });
  assert.equal(ok.status, 201);
  const doc = await ok.json();
  assert.ok(doc.client_id.startsWith('croa_'));
  assert.equal(doc.client_name, 'Claude Desktop');
});

test('MCP 401 unauthorized returns RFC 9728 WWW-Authenticate header', async () => {
  const res = await handleMcpRequest({
    request: new Request('https://creativerushai.com/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_account_balance', arguments: {} },
      }),
    }),
    env: TEST_ENV,
  });
  assert.equal(res.status, 401);
  const wwwAuth = res.headers.get('www-authenticate') || '';
  assert.match(wwwAuth, /resource_metadata="https:\/\/creativerushai\.com\/\.well-known\/oauth-protected-resource"/);
});

test('QR SVG generator builds valid square matrices for short and long signed URLs', () => {
  const shortMat = encodeQrMatrix('https://creativerushai.com/mcp/');
  assert.equal(shortMat.length, shortMat[0].length);
  assert.ok(shortMat.length >= 25);

  const longUrl =
    'https://creativerushai.com/ver/?src=' +
    encodeURIComponent(
      'https://ozkewphfxaohtihxmgoo.supabase.co/storage/v1/object/sign/generation-references/41f1e824/renders/final_prod_e2e.mp4?token=' +
        'a'.repeat(180),
    ) +
    '&title=Anuncio+Rovina';
  const svg = renderQrSvg(longUrl, { size: 220 });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('<path d="M'));
});
