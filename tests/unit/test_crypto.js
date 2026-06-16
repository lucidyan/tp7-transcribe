// Unit tests for js/crypto.js — storage obfuscation envelope
// ==========================================================

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, decrypt } from '../../js/crypto.js';

describe('crypto storage envelope', () => {
    it('round-trips plaintext with the same passphrase', async () => {
        const stored = await encrypt('hello tp7', 'passphrase');
        assert.equal(await decrypt(stored, 'passphrase'), 'hello tp7');
    });

    it('throws for a wrong passphrase', async () => {
        const stored = await encrypt('secret', 'passphrase');
        await assert.rejects(
            () => decrypt(stored, 'wrong-passphrase'),
            /Stored data could not be decrypted/
        );
    });

    it('throws for tampered ciphertext', async () => {
        const stored = JSON.parse(await encrypt('secret', 'passphrase'));
        stored.data[0] ^= 1;
        await assert.rejects(
            () => decrypt(JSON.stringify(stored), 'passphrase'),
            /Stored data could not be decrypted/
        );
    });
});
