import { handleOAuthApprove } from '../../../src/mcp-oauth.js';

export const onRequestPost = (context) => handleOAuthApprove(context);
export const onRequestOptions = (context) => handleOAuthApprove(context);
export const onRequest = (context) => handleOAuthApprove(context);
