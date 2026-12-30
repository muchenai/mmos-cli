import { randomUUID } from 'node:crypto';
import { link, lstat, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { CliError } from './output.js';
import { buildNonContractHttpError, enrichContractError } from './http.js';
export async function downloadFile(origin, path, token, output, overwrite = false, timeouts = { connect: 15_000, idle: 15_000, total: 120_000 }, body) {
  const url = new URL(path, origin);
  if (url.origin !== origin || !path.startsWith('/'))
    throw new CliError('ORIGIN_MISMATCH', 6);
  if (!output || output.split(/[\\/]/).includes('..'))
    throw new CliError('INVALID_OUTPUT_PATH');
  const destination = resolve(output);
  if (!overwrite) {
    try {
      await lstat(destination);
      throw new CliError('OUTPUT_EXISTS');
    }
    catch (error) {
      if (error.code !== 'ENOENT')
        throw error;
    }
  }
  const temporary = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`);
  const controller = new AbortController();
  const total = setTimeout(() => controller.abort(), timeouts.total);
  const connect = setTimeout(() => controller.abort(), timeouts.connect);
  let file;
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/octet-stream',
        'Accept-Encoding': 'identity',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    clearTimeout(connect);
    if (response.status >= 300 && response.status < 400)
      throw new CliError('REDIRECT_REJECTED', 6);
    if (!response.body)
      throw new CliError('PROTOCOL_MISMATCH', 6);
    const length = response.headers.get('Content-Length');
    if (length !== null && !/^\d+$/.test(length))
      throw new CliError('PROTOCOL_MISMATCH', 6);
    const expected = length === null ? null : Number(length);
    if (expected !== null && expected > 100_000_000)
      throw new CliError('FILE_TOO_LARGE', 6);
    if (response.headers.get('Content-Encoding') && response.headers.get('Content-Encoding') !== 'identity')
      throw new CliError('PROTOCOL_MISMATCH', 6);
    const reader = response.body.getReader();
    let bytes = 0;
    const errors = [];
    try {
      if (response.ok)
        file = await open(temporary, 'wx', 0o600);
      while (true) {
        const idle = setTimeout(() => controller.abort(), timeouts.idle);
        let part;
        try {
          part = await reader.read();
        }
        finally {
          clearTimeout(idle);
        }
        if (part.done)
          break;
        bytes += part.value.byteLength;
        if (bytes > (response.ok ? 100_000_000 : 64_000))
          throw new CliError('FILE_TOO_LARGE', 6);
        if (file)
          await file.writeFile(part.value);
        else
          errors.push(part.value);
      }
      if (expected !== null && bytes !== expected)
        throw new CliError('DOWNLOAD_INCOMPLETE', 6);
      if (!response.ok) {
        const rawText = Buffer.concat(errors).toString('utf8');
        const contentType = response.headers.get('content-type');
        let envelope;
        try {
          envelope = JSON.parse(rawText);
        }
        catch {
          throw buildNonContractHttpError(response.status, rawText, contentType);
        }
        if (!envelope || typeof envelope !== 'object' || envelope.ok !== false || !envelope.error || !/^[A-Z][A-Z0-9_]*$/.test(envelope.error.code) || typeof envelope.meta?.request_id !== 'string' || envelope.meta.contract_version !== '1') {
          throw buildNonContractHttpError(response.status, rawText, contentType, envelope);
        }
        enrichContractError(envelope.error, response.status);
        const exitCode = response.status >= 500 ? 6 : ({ 401: 3, 403: 4, 409: 5, 429: 6 }[response.status] ?? 2);
        throw new CliError(envelope.error.code, exitCode, envelope.error.hint, envelope);
      }
    }
    finally {
      void reader.cancel().catch(() => { });
      reader.releaseLock();
    }
    const receipt = { output: destination, bytes };
    const certificate = path === '/api/v1/assistant/commands/hr.certificate-batches.preview-pdf/download';
    if (certificate || path === '/api/v1/assistant/commands/hr.contract-batches.preview-pdf/download') {
      const fingerprint = response.headers.get('X-MMOS-Preview-Fingerprint');
      const person = response.headers.get('X-MMOS-Sample-Person-Id');
      const item = response.headers.get('X-MMOS-Sample-Item-Key');
      if (!fingerprint)
        throw new CliError('PROTOCOL_MISMATCH', 6);
      receipt.preview_fingerprint = fingerprint;
      if (person !== null) {
        if (!/^[1-9]\d*$/.test(person) || !Number.isSafeInteger(Number(person)))
          throw new CliError('PROTOCOL_MISMATCH', 6);
        receipt.sample_person_id = Number(person);
      }
      if (item)
        receipt.sample_item_key = item;
      if (certificate) {
        const previewToken = response.headers.get('X-MMOS-Preview-Token');
        if (!previewToken || !person)
          throw new CliError('PROTOCOL_MISMATCH', 6);
        receipt.preview_token = previewToken;
      }
    }
    await file.sync();
    await file.close();
    file = undefined;
    if (overwrite) {
      await rename(temporary, destination);
    }
    else {
      try {
        await link(temporary, destination);
      }
      catch (error) {
        if (error.code === 'EEXIST')
          throw new CliError('OUTPUT_EXISTS');
        throw error;
      }
      await unlink(temporary);
    }
    return receipt;
  }
  catch (error) {
    controller.abort();
    if (error instanceof CliError)
      throw error;
    if (error.name === 'AbortError')
      throw new CliError('DOWNLOAD_TIMEOUT', 6);
    throw new CliError('DOWNLOAD_FAILED', 6);
  }
  finally {
    clearTimeout(total);
    clearTimeout(connect);
    await file?.close().catch(() => { });
    await unlink(temporary).catch(() => { });
  }
}
