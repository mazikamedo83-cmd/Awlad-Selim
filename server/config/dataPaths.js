import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let dataDir = path.resolve(process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR || path.join(__dirname, '..', 'data'));

export function refreshDataPathsFromEnv() {
  dataDir = path.resolve(process.env.TEJARTY_DATA_DIR || process.env.AWLAD_DATA_DIR || path.join(__dirname, '..', 'data'));
  return { dataDir };
}

export function getDataDirectory() {
  return dataDir;
}

export function getDataPaths() {
  return { dataDir };
}
