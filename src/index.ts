#!/usr/bin/env node
import { Agent } from './core/Agent';
import { initializeConfigManager, getConfigManager, describeConfig } from './config';
import logger, { initializeLogger } from './utils/logger';
import minimist from 'minimist';
import { runCli, selectMode } from './cli/index';
import * as path from 'path';

// Parse command line arguments and determine mode (CLI vs agent)
const args = minimist(process.argv.slice(2));
const command = args._[0] === undefined ? undefined : String(args._[0]);
// Determine config path: flag or default to workspace config/agent.yaml
const configPath = args.config || path.resolve(process.cwd(), 'config', 'agent.yaml');
// The host's own settings, laid over the packaged file; defaults to LOCAL_CONFIG_PATH.
const localConfigPath: string | undefined = args['local-config'];

// Initialize configuration and logger
try {
  initializeConfigManager(configPath, localConfigPath);
  initializeLogger();
  const config = getConfigManager().config;
  logger.debug('Configuration loaded:', describeConfig(config));
} catch (e: any) {
  console.error('Configuration error:', e.message);
  process.exit(1);
}

// Dispatch CLI or start agent
if (command !== undefined && selectMode(command) === 'cli') {
  runCli(command, args)
    .then(() => process.exit(0))
    .catch((err: any) => {
      console.error(err.message || err);
      process.exit(1);
    });
} else {
  const agent = new Agent();
  async function main() {
    try {
      await agent.start();
      logger.info('Agent started successfully. Press Ctrl+C to stop.');
    } catch (error: any) {
      logger.error('Failed to start agent:', error.message || error);
      process.exit(1);
    }
  }
  main();
}

// Graceful shutdown is handled by signal handlers in Agent.ts
