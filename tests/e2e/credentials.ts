// Zentrale E2E-Zugangsdaten für alle Tests.
//
// Reihenfolge:
//   1. tests/e2e/credentials.json  (lokal, per .gitignore ausgeschlossen –
//      muss zum Admin-Passwort der laufenden Test-DB passen)
//   2. Umgebungsvariablen E2E_USER / E2E_PASS
//   3. Default admin / admin123
//
// Hinweis: Die Sandbox-Umgebung setzt teils ein eigenes E2E_PASS, das nicht
// zum DB-Passwort passt. Deshalb hat die lokale Datei Vorrang vor der ENV.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function fromFile(): { user?: string; pass?: string } {
  const file = join(__dirname, 'credentials.json');
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return { user: data.user, pass: data.pass };
  } catch {
    return {};
  }
}

const file = fromFile();

export const E2E_USER = file.user || process.env.E2E_USER || 'admin';
export const E2E_PASS = file.pass || process.env.E2E_PASS || 'admin123';
