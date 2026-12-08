import { handleOAuthToken } from '../../src/mcp-oauth.js';

export const onRequestPost = (context) => handleOAuthToken(context);
export const onRequestOptions = (context) => handleOAuthToken(context);
export const onRequest = (context) => handleOAuthToken(context);
