import { createApp } from './app.js';
import { ConfigError, describeConfig, loadConfig } from './config.js';

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`[dbx-widgets] configuration error: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

const app = createApp({ config });
app.listen(config.port, () => {
  console.info(`[dbx-widgets] proxy listening on http://localhost:${config.port}\n  ${describeConfig(config)}`);
});
