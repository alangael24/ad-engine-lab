import { getStudioChat, postStudioChat } from './studio-chat.js';

// Native Cloudflare Pages execution for /api/studio-chat (Render runtime removed).
// Explicitly pins CHAT_RUNTIME_MODE='local' so legacy Cloudflare secrets
// (CHAT_RUNTIME_MODE=remote / CHAT_RUNTIME_URL) can never bounce back to Render.
export async function proxyStudioChat(context) {
  const method = context?.request?.method;
  if (!['GET', 'POST'].includes(method)) {
    return new Response(null, { status: 405, headers: { 'cache-control': 'no-store' } });
  }
  const edgeContext = {
    ...context,
    env: {
      ...(context.env || {}),
      CHAT_RUNTIME_MODE: 'local',
    },
  };
  return method === 'GET' ? getStudioChat(edgeContext) : postStudioChat(edgeContext);
}
