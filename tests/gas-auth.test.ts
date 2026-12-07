import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const token = 'test-token-' + 'a'.repeat(32);

function loadAuth(properties: Record<string, string>) {
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key: string) => properties[key] ?? null }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (_algorithm: string, value: string) => [...createHash('sha256').update(value).digest()],
    },
  };
  return runInNewContext(`${readFileSync('gas/GasAuth.gs', 'utf8')}\n;authorizeGasRequest`, context);
}

describe('GAS server authentication', () => {
  it('permits a configured form key to submit a report', () => {
    const auth = loadAuth({ GAS_AUTH_FORM_TOKEN: token });
    expect(auth({ action: 'LOG_INTERNAL', auth: { keyId: 'form', token } })).toBeNull();
  });

  it.each([
    ['missing token', {}],
    ['unknown key', { keyId: 'other', token }],
    ['wrong token', { keyId: 'form', token: 'x'.repeat(40) }],
    ['short token', { keyId: 'form', token: 'short' }],
  ])('rejects %s without echoing the secret', (_label, credentials) => {
    const auth = loadAuth({ GAS_AUTH_FORM_TOKEN: token });
    const result = auth({ action: 'LOG_INTERNAL', auth: credentials });
    expect(result.code).toBe('UNAUTHORIZED');
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('rejects a missing or short configured secret', () => {
    for (const secret of ['', 'short']) {
      const auth = loadAuth({ GAS_AUTH_FORM_TOKEN: secret });
      expect(auth({ action: 'LOG_INTERNAL', auth: { keyId: 'form', token } }).code).toBe('UNAUTHORIZED');
    }
  });

  it('does not allow a form or bot credential to invoke administrative actions', () => {
    const auth = loadAuth({ GAS_AUTH_FORM_TOKEN: token, GAS_AUTH_BOT_TOKEN: token + 'b' });
    for (const [keyId, roleToken] of [['form', token], ['bot', token + 'b']]) {
      expect(auth({ action: 'RESET_INVENTORY_BALANCES', auth: { keyId, token: roleToken } }).code).toBe('FORBIDDEN');
    }
    for (const [keyId, roleToken] of [['form', token], ['bot', token + 'b']]) {
      for (const action of ['GET_TARGET_SPREADSHEET', 'SET_TARGET_SPREADSHEET']) {
        expect(auth({ action, auth: { keyId, token: roleToken } }).code).toBe('FORBIDDEN');
      }
    }
  });

  it('rejects credentials reused across roles', () => {
    const auth = loadAuth({ GAS_AUTH_FORM_TOKEN: token, GAS_AUTH_ADMIN_TOKEN: token });
    expect(auth({ action: 'LOG_INTERNAL', auth: { keyId: 'form', token } }).code).toBe('UNAUTHORIZED');
    expect(auth({ action: 'ROLLBACK_TRANSACTION', auth: { keyId: 'admin', token } }).code).toBe('UNAUTHORIZED');
  });

  it('allows a configured administrator credential for a known administrative action', () => {
    const auth = loadAuth({ GAS_AUTH_ADMIN_TOKEN: token });
    expect(auth({ action: 'ROLLBACK_TRANSACTION', auth: { keyId: 'admin', token } })).toBeNull();
    for (const action of ['GET_TARGET_SPREADSHEET', 'SET_TARGET_SPREADSHEET']) {
      expect(auth({ action, auth: { keyId: 'admin', token } })).toBeNull();
    }
    expect(auth({ action: 'NOT_AN_ACTION', auth: { keyId: 'admin', token } }).code).toBe('FORBIDDEN');
  });

  it('rejects unauthenticated requests before acquiring a lock or opening a spreadsheet', () => {
    let lockCalls = 0;
    let spreadsheetCalls = 0;
    const context = {
      PropertiesService: { getScriptProperties: () => ({ getProperty: () => token }) },
      Utilities: {
        DigestAlgorithm: { SHA_256: 'sha256' },
        Charset: { UTF_8: 'utf8' },
        computeDigest: (_algorithm: string, value: string) => [...createHash('sha256').update(value).digest()],
      },
      LockService: { getScriptLock: () => { lockCalls++; throw new Error('must not lock'); } },
      SpreadsheetApp: { openById: () => { spreadsheetCalls++; throw new Error('must not open'); } },
      ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
      Logger: { log: () => {} },
    };
    const source = `${readFileSync('gas/GasAuth.gs', 'utf8')}\n${readFileSync('gas/Code_Modular.gs', 'utf8')}\n;doPost`;
    const doPost = runInNewContext(source, context);
    const result = JSON.parse(doPost({ postData: { contents: JSON.stringify({ action: 'LOG_INTERNAL', data: {} }) } }));
    expect(result.code).toBe('UNAUTHORIZED');
    expect(lockCalls).toBe(0);
    expect(spreadsheetCalls).toBe(0);
  });
});
