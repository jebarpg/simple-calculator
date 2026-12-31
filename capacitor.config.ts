import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.simple.calculator',
  appName: "Simple calculator",
  webDir: 'www',
  plugins: {
    CapacitorUpdater: { autoUpdate: false, resetWhenUpdate: true },
  },
};

export default config;
