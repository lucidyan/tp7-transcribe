"""Cluster N: Wrong API key error handling for all providers (9 tests).

Sends real HTTP requests with invalid API keys to each provider's actual
endpoint. Verifies the app handles 401/403 errors gracefully: logs the
HTTP error, restores the Transcribe button, and doesn't crash.

Requires internet access but NO real TP-7 device.
Skipped unless TP7_LIVE_API=1 is set (same pattern as real_device).
"""

import os
import pytest
from tests.helpers import (
    connect_device,
    send_track_event,
    set_api_key,
    wait_for_log,
    get_log_text,
    get_element_text,
    is_disabled,
    wait_for_transcribe_complete,
)

pytestmark = pytest.mark.skipif(
    not os.environ.get("TP7_LIVE_API"),
    reason="TP7_LIVE_API not set — skipping live network tests",
)

BOGUS_KEY = "invalid-key-00000000"

PROVIDERS = [
    pytest.param("elevenlabs", id="elevenlabs"),
    pytest.param("openai", id="openai"),
    pytest.param("groq", id="groq"),
]


@pytest.fixture()
def real_fetch_page(page):
    """Page with BLE mock transfer complete + real fetch restored.

    1. Connect via BLE mock and send a track event
    2. Transfer audio via mock (sets state.transferredSamples + lastWavBlob)
    3. Restore window.fetch to the real implementation (bypass fetch_mock.js)
    """
    connect_device(page)
    send_track_event(page)

    # Do a full mock transfer so app state is properly set
    page.click("#transfer-btn")
    wait_for_log(page, "Transfer complete", timeout=15000)

    # Restore real fetch — fetch_mock stores the original at __fetchMock.__originalFetch
    page.evaluate("window.fetch = window.__fetchMock.__originalFetch")

    return page


def switch_provider_and_transcribe(page, provider_id, key):
    """Select provider, set bogus API key, click Transcribe, wait for completion."""
    # Expand settings if collapsed
    page.evaluate("""() => {
        const block = document.getElementById('settingsBlock');
        if (block && block.classList.contains('collapsed')) {
            document.getElementById('settingsToggle').click();
        }
    }""")
    page.wait_for_timeout(100)

    # Select provider
    page.select_option("#provider", provider_id)
    page.wait_for_timeout(300)

    # Set API key
    set_api_key(page, key)

    # Click Transcribe and wait for it to finish (error or success)
    page.click("#transcribe-btn")
    wait_for_transcribe_complete(page, timeout=30000)


# ---------------------------------------------------------------------------
# Tests: wrong key → HTTP error logged
# ---------------------------------------------------------------------------

class TestWrongKeyError:
    @pytest.mark.parametrize("provider_id", PROVIDERS)
    def test_wrong_key_returns_error(self, real_fetch_page, provider_id):
        """Provider rejects invalid key with HTTP 4xx."""
        switch_provider_and_transcribe(real_fetch_page, provider_id, BOGUS_KEY)
        log = get_log_text(real_fetch_page)
        assert "HTTP 4" in log, f"Expected HTTP 4xx in log, got: {log[-200:]}"

    @pytest.mark.parametrize("provider_id", PROVIDERS)
    def test_wrong_key_button_restored(self, real_fetch_page, provider_id):
        """Transcribe button is re-enabled with original text after error."""
        switch_provider_and_transcribe(real_fetch_page, provider_id, BOGUS_KEY)
        text = get_element_text(real_fetch_page, "#transcribe-btn")
        assert text == "Transcribe"
        assert not is_disabled(real_fetch_page, "#transcribe-btn")

    @pytest.mark.parametrize("provider_id", PROVIDERS)
    def test_wrong_key_no_crash(self, real_fetch_page, provider_id):
        """No uncaught JS errors after provider rejection."""
        switch_provider_and_transcribe(real_fetch_page, provider_id, BOGUS_KEY)
        log = get_log_text(real_fetch_page)
        assert "Uncaught" not in log
