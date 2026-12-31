import { createApp } from './app';
import { getConfigDir, loadSettings } from './config';

const PORT = Number(process.env.PORT) || 5056;
const HOST = process.env.HOST || '0.0.0.0';

const settings = loadSettings();
const app = createApp();

app.listen(PORT, HOST, () => {
  console.log(`[PlexSweep] Server listening on http://${HOST}:${PORT}`);
  console.log(`[PlexSweep] Config directory: ${getConfigDir()}`);
  console.log(
    `[PlexSweep] Mode: ${
      settings.demoMode
        ? 'Demo Mode'
        : settings.plexUrl && settings.plexToken
          ? `Connected to ${settings.plexUrl}`
          : 'Unconfigured (waiting for setup)'
    }${settings.dryRun ? ' [DRY RUN]' : ''}`
  );
});
