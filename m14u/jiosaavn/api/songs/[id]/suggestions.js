import { createVercelHandler } from '../../../core/vercel.mjs';

export default createVercelHandler({
  defaultPath: (req) => `/api/songs/${encodeURIComponent(req?.query?.id ?? '')}/suggestions`,
});
