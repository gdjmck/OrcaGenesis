import fs from 'node:fs';
import { loadConfig } from '@orca-genesis/shared';

const cfg = loadConfig();
for (const dir of [cfg.worktreesDir, cfg.artifactsDir]) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`Cleaned ${dir}`);
  }
}
