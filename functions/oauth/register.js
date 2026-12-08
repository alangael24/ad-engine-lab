import { handleOAuthRegister } from '../../src/mcp-oauth.js';

export const onRequestPost = (context) => handleOAuthRegister(context);
export const onRequestOptions = (context) => handleOAuthRegister(context);
export const onRequest = (context) => handleOAuthRegister(context);
