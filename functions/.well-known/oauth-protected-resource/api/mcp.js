import { handleProtectedResourceMetadata } from '../../../../src/mcp-oauth.js';

export const onRequestGet = (context) => handleProtectedResourceMetadata(context);
export const onRequestOptions = (context) => handleProtectedResourceMetadata(context);
export const onRequest = (context) => handleProtectedResourceMetadata(context);
