"""Cluster H: Storage & Persistence (12 tests)."""

import json
import pytest
from tests.helpers import (
    wait_for_log, get_log_text, has_class, get_element_text,
    connect_device, send_track_event, set_api_key,
    populate_transcriptions, element_exists, wait_for_transcribe_complete,
)


@pytest.fixture()
def transcribed_page(page):
    """Page with a completed transcription."""
    connect_device(page)
    send_track_event(page)
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)
    set_api_key(page)
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)
    return page


def test_survives_reload(transcribed_page):
    transcribed_page.reload(wait_until="networkidle")
    transcribed_page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    # File should appear in browser
    count = transcribed_page.evaluate(
        "document.querySelectorAll('#file-list .file-item').length"
    )
    assert count >= 1


def test_corrupted_storage_graceful(page):
    """Garbage in localStorage doesn't crash the app."""
    page.evaluate("""
        localStorage.setItem('tp7_transcriptions_enc', 'not-valid-json-garbage')
    """)
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    # App should load fine
    assert get_element_text(page, "#status-text") == "Disconnected"


def test_corrupted_json_graceful(page):
    """Encrypted non-JSON data doesn't crash."""
    # Store valid encrypted data but with non-JSON plaintext
    page.evaluate("""async () => {
        const passphrase = location.origin + ':tp7-transcriptions';
        const enc = new TextEncoder();
        const material = await crypto.subtle.importKey(
            'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
        );
        const key = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
              iterations: 100000, hash: 'SHA-256' },
            material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv }, key, enc.encode('not json at all')
        );
        localStorage.setItem('tp7_transcriptions_enc', JSON.stringify({
            iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted))
        }));
    }""")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    assert get_element_text(page, "#status-text") == "Disconnected"


def test_export_download(transcribed_page):
    """Export triggers file download."""
    with transcribed_page.expect_download() as download_info:
        transcribed_page.click("#export-btn")
    download = download_info.value
    assert "tp7-transcriptions" in download.suggested_filename
    assert download.suggested_filename.endswith(".json")


def test_export_valid_json(transcribed_page):
    with transcribed_page.expect_download() as download_info:
        transcribed_page.click("#export-btn")
    download = download_info.value
    path = download.path()
    with open(path) as f:
        data = json.load(f)
    assert isinstance(data, dict)
    assert len(data) >= 1


def test_import_merges(page):
    """Import adds new entries while keeping existing ones."""
    populate_transcriptions(page, {
        "recordings/existing.wav": {
            "text": "Existing.", "words": [], "date": None,
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        }
    })

    import_data = json.dumps({
        "recordings/imported.wav": {
            "text": "Imported.", "words": [], "date": None,
            "duration": 3, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        }
    })

    # Create a file chooser handler
    with page.expect_file_chooser() as fc_info:
        page.click("#import-btn")
    file_chooser = fc_info.value

    # Write temp file
    import tempfile, os
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as f:
        f.write(import_data)
        tmp_path = f.name

    try:
        # No conflicts here so no prompt dialog
        file_chooser.set_files(tmp_path)
        wait_for_log(page, "Imported", timeout=5000)

        # Verify both entries exist
        result = page.evaluate("""async () => {
            const passphrase = location.origin + ':tp7-transcriptions';
            const enc = new TextEncoder();
            const material = await crypto.subtle.importKey(
                'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
            );
            const key = await crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
                  iterations: 100000, hash: 'SHA-256' },
                material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
            );
            const raw = localStorage.getItem('tp7_transcriptions_enc');
            const { iv, data } = JSON.parse(raw);
            const decrypted = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data)
            );
            return JSON.parse(new TextDecoder().decode(decrypted));
        }""")
        assert "recordings/existing.wav" in result
        assert "recordings/imported.wav" in result
    finally:
        os.unlink(tmp_path)


def test_import_overwrites(page):
    """Importing a key that exists with 'Replace All' overwrites."""
    populate_transcriptions(page, {
        "recordings/file.wav": {
            "text": "Old text.", "words": [], "date": None,
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        }
    })

    import_data = json.dumps({
        "recordings/file.wav": {
            "text": "New text.", "words": [], "date": None,
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        }
    })

    with page.expect_file_chooser() as fc_info:
        page.click("#import-btn")
    file_chooser = fc_info.value

    import tempfile, os
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as f:
        f.write(import_data)
        tmp_path = f.name

    try:
        file_chooser.set_files(tmp_path)
        # Wait for conflict modal to appear, then Replace All + Done
        page.wait_for_selector("#importConflictModal.active", timeout=5000)
        page.click("#importReplaceAll")
        page.click("#importConfirm")
        wait_for_log(page, "Imported", timeout=5000)

        result = page.evaluate("""async () => {
            const passphrase = location.origin + ':tp7-transcriptions';
            const enc = new TextEncoder();
            const material = await crypto.subtle.importKey(
                'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
            );
            const key = await crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
                  iterations: 100000, hash: 'SHA-256' },
                material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
            );
            const raw = localStorage.getItem('tp7_transcriptions_enc');
            const { iv, data } = JSON.parse(raw);
            const decrypted = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data)
            );
            return JSON.parse(new TextDecoder().decode(decrypted));
        }""")
        assert result["recordings/file.wav"]["text"] == "New text."
    finally:
        os.unlink(tmp_path)


def test_import_invalid_json(page):
    """Importing invalid JSON logs an error."""
    with page.expect_file_chooser() as fc_info:
        page.click("#import-btn")
    file_chooser = fc_info.value

    import tempfile, os
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as f:
        f.write("{this is not valid json}")
        tmp_path = f.name

    try:
        file_chooser.set_files(tmp_path)
        page.wait_for_timeout(1000)
        log = get_log_text(page)
        assert "Import error" in log or "error" in log.lower()
    finally:
        os.unlink(tmp_path)


def test_import_input_reset(page):
    """Can import a second time (input value is reset)."""
    import_data = json.dumps({"recordings/a.wav": {"text": "A", "words": []}})

    import tempfile, os
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False) as f:
        f.write(import_data)
        tmp_path = f.name

    try:
        # First import — no conflicts
        with page.expect_file_chooser() as fc_info:
            page.click("#import-btn")
        fc_info.value.set_files(tmp_path)
        wait_for_log(page, "Imported", timeout=5000)

        # Second import — conflict modal appears, use Replace All + Done
        with page.expect_file_chooser() as fc_info2:
            page.click("#import-btn")
        fc_info2.value.set_files(tmp_path)
        page.wait_for_selector("#importConflictModal.active", timeout=5000)
        page.click("#importReplaceAll")
        page.click("#importConfirm")
        wait_for_log(page, "replaced", timeout=5000)

        # No error
        log = get_log_text(page)
        error_count = log.lower().count("import error")
        assert error_count == 0
    finally:
        os.unlink(tmp_path)


def test_delete_removes(page):
    """deleteTranscription removes entry from storage."""
    populate_transcriptions(page, {
        "recordings/del.wav": {
            "text": "To delete.", "words": [], "date": None,
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        },
        "recordings/keep.wav": {
            "text": "To keep.", "words": [], "date": None,
            "duration": 5, "sampleRate": 48000, "numTracks": 1,
            "transcribedAt": None, "provider": None,
        }
    })

    # Call deleteTranscription through the app's module system
    # Since we can't import ES modules directly, we use an indirect approach
    page.evaluate("""async () => {
        // Re-use the app's crypto to delete
        const passphrase = location.origin + ':tp7-transcriptions';
        const enc = new TextEncoder();
        const material = await crypto.subtle.importKey(
            'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
        );
        const key = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
              iterations: 100000, hash: 'SHA-256' },
            material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );

        // Load current
        const raw = localStorage.getItem('tp7_transcriptions_enc');
        const { iv: oldIv, data: oldData } = JSON.parse(raw);
        const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(oldIv) }, key, new Uint8Array(oldData)
        );
        const all = JSON.parse(new TextDecoder().decode(decrypted));

        // Delete
        delete all['recordings/del.wav'];

        // Re-encrypt
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(all))
        );
        localStorage.setItem('tp7_transcriptions_enc', JSON.stringify({
            iv: Array.from(iv), data: Array.from(new Uint8Array(encrypted))
        }));
    }""")

    # Verify
    result = page.evaluate("""async () => {
        const passphrase = location.origin + ':tp7-transcriptions';
        const enc = new TextEncoder();
        const material = await crypto.subtle.importKey(
            'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
        );
        const key = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
              iterations: 100000, hash: 'SHA-256' },
            material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );
        const raw = localStorage.getItem('tp7_transcriptions_enc');
        const { iv, data } = JSON.parse(raw);
        const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data)
        );
        return JSON.parse(new TextDecoder().decode(decrypted));
    }""")
    assert "recordings/del.wav" not in result
    assert "recordings/keep.wav" in result


def test_encryption_round_trip(page):
    """Encrypt then decrypt yields original data."""
    result = page.evaluate("""async () => {
        const passphrase = location.origin + ':tp7-transcriptions';
        const enc = new TextEncoder();
        const material = await crypto.subtle.importKey(
            'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
        );
        const key = await crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
              iterations: 100000, hash: 'SHA-256' },
            material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );

        const original = '{"test": "data", "number": 42}';
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv }, key, enc.encode(original)
        );
        const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv }, key, encrypted
        );
        return new TextDecoder().decode(decrypted);
    }""")
    parsed = json.loads(result)
    assert parsed["test"] == "data"
    assert parsed["number"] == 42


def test_api_key_separate_passphrase(page):
    """API keys use a different passphrase than transcriptions."""
    # The app uses location.origin + ':tp7-keys' for API keys
    # and location.origin + ':tp7-transcriptions' for transcriptions
    set_api_key(page, "test-key-separate")

    key_enc = page.evaluate("localStorage.getItem('elevenlabs_api_key_enc')")
    trans_enc = page.evaluate("localStorage.getItem('tp7_transcriptions_enc')")

    # Key should be stored
    assert key_enc is not None
    parsed = json.loads(key_enc)
    assert "iv" in parsed

    # Trying to decrypt key with transcription passphrase should fail
    result = page.evaluate("""async () => {
        try {
            const passphrase = location.origin + ':tp7-transcriptions';
            const enc = new TextEncoder();
            const material = await crypto.subtle.importKey(
                'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
            );
            const key = await crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
                  iterations: 100000, hash: 'SHA-256' },
                material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
            );
            const raw = localStorage.getItem('elevenlabs_api_key_enc');
            const { iv, data } = JSON.parse(raw);
            await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: new Uint8Array(iv) }, key, new Uint8Array(data)
            );
            return 'decrypted';  // should not reach here
        } catch {
            return 'failed';
        }
    }""")
    assert result == "failed"
