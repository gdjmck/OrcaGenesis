import path from 'node:path';
import { createOrcaServer } from '../apps/api/src/server.js';
import { ensureBugfixFixtureRepo } from '../experiments/fixture-factory.js';

async function main() {
  const ctx = await createOrcaServer();
  const seeded = ctx.seedDefaultGenomes();
  const fixturePath = ensureBugfixFixtureRepo(path.join(ctx.config.dataDir, 'fixtures', 'discount-repo'));

  console.log('ORCA Genesis DB initialized:', ctx.config.dbPath);
  console.log(`Seeded/available genomes: ${seeded.length}`);
  console.log('Benchmark fixture repo ready:', fixturePath);
  await ctx.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
