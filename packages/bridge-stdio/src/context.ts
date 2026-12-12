import { AsyncLocalStorage } from 'node:async_hooks';

type RequestContext = {
  clientTokenId: string;
  clientTokenPrefix: string;
};

export const requestContext = new AsyncLocalStorage<RequestContext>();
