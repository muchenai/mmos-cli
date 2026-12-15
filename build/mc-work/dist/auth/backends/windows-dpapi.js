import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { CliError } from '../../runtime/output.js';
import { atomicJson, MISSING, readJson } from '../../runtime/profile.js';
import { defaultCommandRunner } from './types.js';
export class WindowsDpapiBackend {
    directory;
    runner;
    id = 'windows-dpapi';
    name = 'Windows CurrentUser DPAPI';
    location;
    constructor(directory, key, runner = defaultCommandRunner) {
        this.directory = directory;
        this.runner = runner;
        this.location = join(directory, `${key}.credentials.json`);
    }
    async dpapi(mode, value) {
        // Only the static program appears in argv. Sensitive data uses private stdin/stdout pipes.
        const program = `Add-Type -AssemblyName System.Security; $ErrorActionPreference='Stop'; $v=[Console]::In.ReadToEnd(); $b=[Convert]::FromBase64String($v); $r=[Security.Cryptography.ProtectedData]::${mode}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($r))`;
        const result = await this.runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', program], { stdin: value, timeoutMs: 10_000, windowsHide: true });
        if (result.errorCode || result.code !== 0 || !result.stdout) {
            throw new CliError('SECURE_STORE_FAILED', 6);
        }
        return result.stdout;
    }
    async save(plaintext) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const ciphertext = await this.dpapi('Protect', Buffer.from(plaintext, 'utf8').toString('base64'));
        await atomicJson(this.location, { version: 1, ciphertext });
    }
    async load() {
        const raw = await readJson(this.location, MISSING);
        if (raw === MISSING)
            return null;
        const stored = raw;
        if (!stored || typeof stored !== 'object' || Array.isArray(stored) || stored.version !== 1 || typeof stored.ciphertext !== 'string') {
            throw new CliError('SECURE_STORE_FAILED', 6);
        }
        try {
            return Buffer.from(await this.dpapi('Unprotect', stored.ciphertext), 'base64').toString('utf8');
        }
        catch {
            throw new CliError('SECURE_STORE_FAILED', 6);
        }
    }
    async clear() {
        await unlink(this.location).catch(error => {
            if (error.code !== 'ENOENT')
                throw error;
        });
    }
}
