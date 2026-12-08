import { createWebServer } from './web.mjs';

const port = Number(process.env.PORT || 10000);
createWebServer({ audioOnly: process.env.M14U_RENDER_AUDIO_ONLY !== 'false' }).listen(port, '0.0.0.0');
