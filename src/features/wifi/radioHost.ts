// src/features/wifi/radioHost.ts
//
// The real host behind radioChange.ts: the hostapd files, the hostapd service, and `iw`.

import { execute_argv } from '../../utils/exec';
import { applyToHostapd, readHostapdConfig, writeHostapdConfig } from './hostapdService';
import { RadioHost } from './radioChange';

export function radioHost(report: (message: string) => Promise<void>): RadioHost {
  return {
    read: readHostapdConfig,
    write: writeHostapdConfig,
    restart: () => applyToHostapd('restart'),
    iw: async (args) => {
      const result = await execute_argv('iw', args, { quiet: true });
      if (result.exitCode !== 0) throw new Error(result.stderr.trim() || result.spawnError || `iw exit ${result.exitCode}`);
      return result.stdout;
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    report,
  };
}
