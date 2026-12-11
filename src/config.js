import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

export function getConfig() {
  const baseUrl = (process.env.BELLHAVEN_BASE_URL || 'https://analyst-assessment-production.up.railway.app').replace(
    /\/+$/,
    ''
  );
  const apiToken = process.env.CRM_API_TOKEN || '';
  const port = Number(process.env.PORT || 3456);
  const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT_DIR, 'data');
  const storePath = path.join(dataDir, 'store.json');

  return {
    baseUrl,
    apiBaseUrl: `${baseUrl}/api/v1`,
    crmBrowserBaseUrl: apiToken ? `${baseUrl}/crm/${apiToken}/accounts` : `${baseUrl}/crm`,
    apiToken,
    port,
    dataDir,
    storePath,
  };
}
