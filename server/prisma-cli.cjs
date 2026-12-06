const path = require('path');
const { spawnSync } = require('child_process');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const prismaCli = require.resolve('prisma');
const result = spawnSync(
  process.execPath,
  [prismaCli, ...process.argv.slice(2), '--schema', '../prisma/schema.prisma'],
  { cwd: __dirname, env: process.env, stdio: 'inherit' }
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);
