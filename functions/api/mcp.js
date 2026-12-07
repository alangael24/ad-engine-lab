/**
 * CreativeRush AI — Hosted MCP Streamable HTTP endpoint (`/api/mcp`).
 *
 * GET     /api/mcp — Server discovery JSON + CORS headers.
 * OPTIONS /api/mcp — CORS preflight (`204`).
 * POST    /api/mcp — Model Context Protocol (MCP) JSON-RPC 2.0 handler (`2025-03-26`).
 */
import { handleMcpRequest } from '../../src/mcp-server.js';

export const onRequestGet = (context) => handleMcpRequest(context);
export const onRequestPost = (context) => handleMcpRequest(context);
export const onRequestOptions = (context) => handleMcpRequest(context);
export const onRequest = (context) => handleMcpRequest(context);
