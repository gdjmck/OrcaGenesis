import { createLogger } from '@orca-genesis/shared';
import { createOrcaServer } from './server.js';

const logger = createLogger('orca-api');

async function main() {
  const ctx = await createOrcaServer();
  ctx.seedDefaultGenomes();

  await ctx.app.listen({
    host: ctx.config.apiHost,
    port: ctx.config.apiPort,
  });

  logger.info('ORCA Genesis API server listening', {
    url: `http://${ctx.config.apiHost}:${ctx.config.apiPort}`,
    dbPath: ctx.config.dbPath,
  });

  const shutdown = async () => {
    logger.info('Shutting down ORCA Genesis API server');
    await ctx.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  logger.error('Failed to start API server', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
