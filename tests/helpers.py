"""Shared test utilities for TP-7 Transcriber test suite."""

from __future__ import annotations
import json
import time


def wait_for_log(page, text: str, timeout: int = 5000) -> bool:
    """Wait for #log to contain the given text."""
    try:
        page.wait_for_function(
            f"() => document.getElementById('log')?.textContent.includes({json.dumps(text)})",
            timeout=timeout,
        )
        return True
    except Exception:
        return False


def get_log_text(page) -> str:
    """Return the full text content of #log."""
    return page.evaluate("document.getElementById('log')?.textContent || ''")


def connect_device(page):
    """Click Connect and wait for Connected status."""
    page.click("#connect-btn")
    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected')",
        timeout=10000,
    )


def send_track_event(
    page,
    folder: str = "recordings",
    filename: str = "2026-02-05_174950_000.wav",
    sample_rate: int = 48000,
    num_frames: int = 480000,
    num_tracks: int = 1,
    date_str: str = "2026-02-05T17:49:50",
):
    """Send a TRACK_EVENT via the BLE mock."""
    page.evaluate(
        f"""() => window.__bleMock.sendTrackEvent(
            {json.dumps(folder)},
            {json.dumps(filename)},
            {sample_rate},
            {num_frames},
            {num_tracks},
            {json.dumps(date_str)}
        )"""
    )
    # Wait for the filename to appear in DOM
    page.wait_for_function(
        f"() => document.getElementById('filename')?.textContent.includes({json.dumps(filename)})",
        timeout=5000,
    )


def set_api_key(page, key: str = "test-api-key-12345678"):
    """Expand settings and set an API key."""
    # Expand settings if collapsed
    page.evaluate("""() => {
        const block = document.getElementById('settingsBlock');
        if (block.classList.contains('collapsed')) {
            document.getElementById('settingsToggle').click();
        }
    }""")
    page.wait_for_timeout(100)

    # Set the API key by typing into the field and triggering change
    page.evaluate(f"""() => {{
        const input = document.getElementById('apiKey');
        input.value = {json.dumps(key)};
        input.dispatchEvent(new Event('change', {{ bubbles: true }}));
    }}""")
    # Wait for save confirmation
    wait_for_log(page, "API key saved", timeout=3000)


def trigger_transcription(page):
    """Click Transcribe and wait for completion."""
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page)


def wait_for_transcribe_complete(page, timeout=15000):
    """Wait for transcription to finish (button disabled → re-enabled with 'Transcribe')."""
    # First wait for the handler to start (button becomes disabled)
    page.wait_for_function(
        "() => document.getElementById('transcribe-btn')?.disabled === true",
        timeout=timeout,
    )
    # Then wait for completion (button text returns to 'Transcribe' and re-enabled)
    page.wait_for_function(
        "() => { const b = document.getElementById('transcribe-btn'); return !b.disabled && b.textContent === 'Transcribe'; }",
        timeout=timeout,
    )


def populate_transcriptions(page, data: dict):
    """Encrypt and store transcription data in localStorage.

    Uses the app's own crypto module (real crypto.subtle) via page.evaluate.
    """
    data_json = json.dumps(data)
    page.evaluate(
        """async (dataJson) => {
            const passphrase = location.origin + ':tp7-transcriptions';

            // Derive key
            const enc = new TextEncoder();
            const material = await crypto.subtle.importKey(
                'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
            );
            const key = await crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: enc.encode('tp7-salt-v1'),
                  iterations: 100000, hash: 'SHA-256' },
                material,
                { name: 'AES-GCM', length: 256 },
                false, ['encrypt', 'decrypt']
            );

            // Encrypt
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const encrypted = await crypto.subtle.encrypt(
                { name: 'AES-GCM', iv }, key, enc.encode(dataJson)
            );

            const stored = JSON.stringify({
                iv: Array.from(iv),
                data: Array.from(new Uint8Array(encrypted))
            });
            localStorage.setItem('tp7_transcriptions_enc', stored);
        }""",
        data_json,
    )


def read_clipboard(page) -> str:
    """Read clipboard text."""
    return page.evaluate("navigator.clipboard.readText()")


def get_element_text(page, selector: str) -> str:
    """Get textContent of an element."""
    return page.evaluate(f"document.querySelector({json.dumps(selector)})?.textContent || ''")


def is_visible(page, selector: str) -> bool:
    """Check if element is visible (not hidden class, display not none)."""
    return page.evaluate(f"""() => {{
        const el = document.querySelector({json.dumps(selector)});
        if (!el) return false;
        if (el.classList.contains('hidden')) return false;
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
    }}""")


def is_disabled(page, selector: str) -> bool:
    """Check if element is disabled."""
    return page.evaluate(f"document.querySelector({json.dumps(selector)})?.disabled ?? false")


def has_class(page, selector: str, cls: str) -> bool:
    """Check if element has a specific class."""
    return page.evaluate(
        f"document.querySelector({json.dumps(selector)})?.classList.contains({json.dumps(cls)}) ?? false"
    )


def element_exists(page, selector: str) -> bool:
    """Check if element exists in DOM."""
    return page.evaluate(f"!!document.querySelector({json.dumps(selector)})")


def setup_transferred_state(page):
    """Set up app state as if a transfer was completed.

    Uses page.evaluate to inject into the ES module state by going through
    the global __testHelper and then manipulating the DOM to match.
    """
    page.evaluate("""() => {
        const helper = window.__testHelper.simulateTransferComplete();

        // We need to inject into ES module state. Since we can't import
        // directly, we use a trick: override the transferBtn click to
        // set state, then simulate the completion.
        const transferBtn = document.getElementById('transfer-btn');
        const transcribeBtn = document.getElementById('transcribe-btn');
        const previewBtn = document.getElementById('preview-btn');

        // Set DOM state
        transferBtn.textContent = 'Transferred';
        transferBtn.disabled = true;
        transcribeBtn.disabled = false;
        if (previewBtn) previewBtn.disabled = false;

        // Store samples and blob globally for the transcribe handler to find
        window.__transferResult = helper;
    }""")


# ===========================================================================
# Real-device helpers (used when TP7_REAL=1)
# ===========================================================================

def connect_device_real(context, page, timeout=60000, retries=5):
    """Click Connect and auto-select TP-7 via CDP DeviceAccess.

    The callback only STORES device info; the MAIN thread calls selectPrompt.
    This avoids the sync deadlock that kills the BLE picker when cdp.send()
    is called from inside an event callback.
    """
    import sys

    for attempt in range(1, retries + 1):
        cdp = context.new_cdp_session(page)
        cdp.send("DeviceAccess.enable")

        # Callback stores device info — does NOT call cdp.send()
        prompt_info = {}

        def on_prompt(params):
            devices = params.get("devices", [])
            tp7 = next((d for d in devices if "TP-7" in d.get("name", "")), None)
            if tp7:
                prompt_info["request_id"] = params["id"]
                prompt_info["device_id"] = tp7["id"]

        cdp.on("DeviceAccess.deviceRequestPrompted", on_prompt)

        try:
            print(f"\n>>> BLE connect attempt {attempt}/{retries} — "
                  f"ensure TP-7 BT is enabled! (timeout: {timeout // 1000}s)",
                  file=sys.stderr, flush=True)
            page.click("#connect-btn")

            # Poll until CDP finds the TP-7, then select from MAIN thread
            poll_ms = 500
            polls = timeout // poll_ms
            for i in range(polls):
                if prompt_info:
                    print(f">>> TP-7 found! Selecting device {prompt_info['device_id']}...",
                          file=sys.stderr, flush=True)
                    result = cdp.send("DeviceAccess.selectPrompt", {
                        "id": prompt_info["request_id"],
                        "deviceId": prompt_info["device_id"],
                    })
                    print(f">>> selectPrompt result: {result}", file=sys.stderr, flush=True)
                    break
                page.wait_for_timeout(poll_ms)  # Yields to Playwright event loop
            else:
                raise TimeoutError("TP-7 not found in BLE scan")

            # Check app log after select
            page.wait_for_timeout(2000)
            log = page.evaluate("document.getElementById('log')?.textContent || ''")
            print(f">>> App log after select: {log[:200]}", file=sys.stderr, flush=True)

            # Wait for app to finish connecting (GATT, greeting, etc.)
            page.wait_for_function(
                "() => document.getElementById('status-text')?.textContent.includes('Connected')",
                timeout=60000,
            )
            print(f">>> Connected!", file=sys.stderr, flush=True)
            return cdp
        except Exception as e:
            try:
                cdp.detach()
            except Exception:
                pass
            if attempt == retries:
                print(f">>> All {retries} attempts failed.",
                      file=sys.stderr, flush=True)
                raise
            print(f">>> Attempt {attempt} failed ({e.__class__.__name__}), "
                  f"retrying in 3s...",
                  file=sys.stderr, flush=True)
            time.sleep(3)
            page.reload(wait_until="networkidle")
            page.wait_for_function(
                "() => document.getElementById('log')?.textContent.includes('Ready')",
                timeout=15000,
            )


def wait_for_track_event(page, timeout=60000):
    """Wait for #filename to have non-empty text (user navigates TP-7 to a track)."""
    page.wait_for_function(
        "() => { const el = document.getElementById('filename'); return el && el.textContent.trim().length > 0; }",
        timeout=timeout,
    )


def wait_for_real_transfer(page, timeout=120000):
    """Click transfer and wait for 'Transfer complete' (real ADPCM transfer is slow)."""
    page.click("#transfer-btn")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Transfer complete')",
        timeout=timeout,
    )
