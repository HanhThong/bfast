// `.bfast/security/`, where reviews and audits are kept. It holds defects that
// are still open and scripts that use them, so it is closed to the other users
// of a machine and git never sees it.

import { chmod, mkdir, writeFile } from 'fs/promises';
import * as path from 'path';

export const SECURITY_FOLDER = '.bfast/security';

/** Makes it, before anything is put in it. */
export async function makeSecurityFolder(folder: string): Promise<void> {
	await mkdir(folder, { recursive: true });
	await closeSecurityFolder(folder);
	await writeFile(path.join(folder, '.gitignore'), '*\n');
}

/**
 * Lets nobody but its owner in, one that an earlier version made too. Nothing on
 * Windows, where a user's folder is closed already, and nothing where there is
 * no such folder.
 */
export async function closeSecurityFolder(folder: string): Promise<void> {
	await chmod(folder, 0o700).catch(() => undefined);
}
