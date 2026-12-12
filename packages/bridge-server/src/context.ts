import { AsyncLocalStorage } from 'node:async_hooks';

type RequestContext = {
  clientTokenId: string;
  clientTokenPrefix: string;
  allowedTools: string[] | null;
};

export const requestContext = new AsyncLocalStorage<RequestContext>();
