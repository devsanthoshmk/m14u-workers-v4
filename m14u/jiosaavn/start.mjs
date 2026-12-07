import { createWebServer } from './web.mjs';

const port = Number(process.env.PORT || 10000);
createWebServer().listen(port, '0.0.0.0');
