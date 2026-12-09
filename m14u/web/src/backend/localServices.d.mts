import type { IncomingMessage, ServerResponse } from 'node:http';

export const localServices: {
  primary: string;
  worker: string;
  relay: string;
  vercelCommit: string;
};

export function createLocalSaavnAdapter(): (
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
) => Promise<boolean>;
