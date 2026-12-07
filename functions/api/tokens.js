/**
 * CreativeRush AI — Personal API Tokens endpoint (`/api/tokens`).
 *
 * GET    /api/tokens            — List active tokens for the authenticated user (never hashes).
 * POST   /api/tokens            — Create a new `cr_live_...` token (max 10 active per user).
 * DELETE /api/tokens?id=<uuid>  — Revoke an existing token (accepts query param or JSON `{ id }`).
 */
import { handleTokensRequest } from '../../src/api-tokens.js';

export const onRequestGet = (context) => handleTokensRequest(context);
export const onRequestPost = (context) => handleTokensRequest(context);
export const onRequestDelete = (context) => handleTokensRequest(context);
export const onRequest = (context) => handleTokensRequest(context);
