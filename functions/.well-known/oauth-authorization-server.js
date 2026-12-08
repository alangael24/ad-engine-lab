import { handleAuthorizationServerMetadata } from '../../src/mcp-oauth.js';

export const onRequestGet = (context) => handleAuthorizationServerMetadata(context);
export const onRequestOptions = (context) => handleAuthorizationServerMetadata(context);
export const onRequest = (context) => handleAuthorizationServerMetadata(context);
