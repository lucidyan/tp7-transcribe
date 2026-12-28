"""Cluster B: Settings & Provider Management (25 tests)."""

import json
import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_visible, is_disabled, has_class,
    element_exists, get_element_text, set_api_key,
)


# --- Settings toggle ---

def test_settings_toggle_expand(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(200)
    assert not has_class(page, "#settingsBlock", "collapsed")


def test_settings_toggle_collapse(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#settingsToggle")
    page.wait_for_timeout(200)
    assert has_class(page, "#settingsBlock", "collapsed")


# --- Default provider ---

def test_default_provider_runs_in_the_browser(page):
    page.evaluate("sessionStorage.setItem('tp7-test-app-default', '1'); localStorage.clear()")
    page.reload()
    page.wait_for_function("() => document.getElementById('provider').options.length > 0")
    assert page.evaluate("document.getElementById('provider').value") == "browser-whisper"


def test_saved_provider_choice_beats_the_default(page):
    assert page.evaluate("document.getElementById('provider').value") == "elevenlabs"


def test_all_builtin_providers_listed(page):
    options = page.evaluate("""
        Array.from(document.getElementById('provider').options).map(o => o.value)
    """)
    assert "elevenlabs" in options
    assert "openai" in options
    assert "groq" in options
    assert len(options) >= 3


# --- Provider switching ---

def test_switch_provider_updates_fields(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.select_option("#provider", "openai")
    page.wait_for_timeout(200)

    endpoint = page.evaluate("document.getElementById('endpoint').value")
    key_header = page.evaluate("document.getElementById('keyHeader').value")

    assert "openai.com" in endpoint
    assert key_header == "Authorization"


def test_switch_to_groq(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.select_option("#provider", "groq")
    page.wait_for_timeout(200)

    endpoint = page.evaluate("document.getElementById('endpoint').value")
    assert "groq.com" in endpoint


# --- Persistence ---

def test_edit_endpoint_persisted(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)

    page.evaluate("""() => {
        const el = document.getElementById('endpoint');
        el.value = 'https://custom.api/transcribe';
        el.dispatchEvent(new Event('change', {bubbles: true}));
    }""")
    page.wait_for_timeout(100)

    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    val = page.evaluate("document.getElementById('endpoint').value")
    assert val == "https://custom.api/transcribe"


def test_edit_key_header_persisted(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)

    page.evaluate("""() => {
        const el = document.getElementById('keyHeader');
        el.value = 'X-Custom-Key';
        el.dispatchEvent(new Event('change', {bubbles: true}));
    }""")
    page.wait_for_timeout(100)

    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    val = page.evaluate("document.getElementById('keyHeader').value")
    assert val == "X-Custom-Key"


def test_edit_params_persisted(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)

    page.evaluate("""() => {
        const el = document.getElementById('paramsJson');
        el.value = '{"custom_param": true}';
        el.dispatchEvent(new Event('change', {bubbles: true}));
    }""")
    page.wait_for_timeout(100)

    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    val = page.evaluate("document.getElementById('paramsJson').value")
    assert '"custom_param": true' in val or '"custom_param":true' in val


# --- API Key ---

def test_api_key_save_encrypted(page):
    set_api_key(page, "sk-test-key-abc123")
    # Value stays empty (mobile paste safety); saved state shows via placeholder
    val = page.evaluate("document.getElementById('apiKey').value")
    assert val == ""
    ph = page.evaluate("document.getElementById('apiKey').placeholder")
    assert "saved" in ph
    # Verify encrypted storage exists
    enc = page.evaluate("localStorage.getItem('elevenlabs_api_key_enc')")
    assert enc is not None
    parsed = json.loads(enc)
    assert "iv" in parsed
    assert "data" in parsed


def test_api_key_load_after_reload(page):
    set_api_key(page, "sk-reload-test")
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    val = page.evaluate("document.getElementById('apiKey').value")
    assert val == ""
    ph = page.evaluate("document.getElementById('apiKey').placeholder")
    assert "saved" in ph


# --- Reset params ---

def test_reset_params_to_defaults(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)

    # Modify params
    page.evaluate("""() => {
        document.getElementById('paramsJson').value = '{"changed": true}';
        document.getElementById('paramsJson').dispatchEvent(new Event('change'));
    }""")
    page.wait_for_timeout(50)

    # Reset
    page.click("#resetParams")
    page.wait_for_timeout(200)

    val = page.evaluate("document.getElementById('paramsJson').value")
    assert "model_id" in val or "scribe_v2" in val


# --- Add provider modal ---

def test_add_provider_modal_opens(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)
    assert has_class(page, "#addProviderModal", "active")


def test_add_provider_success(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)

    page.fill("#newProviderId", "testprov")
    page.fill("#newProviderName", "Test Provider")
    page.fill("#newProviderEndpoint", "https://test.api/v1/transcribe")
    page.click("#confirmAddProvider")
    page.wait_for_timeout(300)

    options = page.evaluate(
        "Array.from(document.getElementById('provider').options).map(o => o.value)"
    )
    assert "testprov" in options


def test_add_provider_missing_fields(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)

    # Leave all fields empty
    page.click("#confirmAddProvider")
    page.wait_for_timeout(200)
    assert "Fill required" in get_log_text(page) or "required" in get_log_text(page).lower()


def test_add_provider_missing_endpoint(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)

    page.fill("#newProviderId", "nope")
    page.fill("#newProviderName", "No Endpoint")
    # No endpoint
    page.click("#confirmAddProvider")
    page.wait_for_timeout(200)
    assert "Fill required" in get_log_text(page) or "required" in get_log_text(page).lower()


def test_add_provider_duplicate_id(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)

    page.fill("#newProviderId", "elevenlabs")
    page.fill("#newProviderName", "Dupe")
    page.fill("#newProviderEndpoint", "https://dupe.api/v1")
    page.click("#confirmAddProvider")
    page.wait_for_timeout(200)
    assert "ID exists" in get_log_text(page) or "exists" in get_log_text(page).lower()


def test_delete_custom_provider(page):
    # First add a custom provider
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)
    page.fill("#newProviderId", "todelete")
    page.fill("#newProviderName", "To Delete")
    page.fill("#newProviderEndpoint", "https://del.api/v1")
    page.click("#confirmAddProvider")
    page.wait_for_timeout(300)

    # Now delete it
    page.on("dialog", lambda d: d.accept())
    page.select_option("#provider", "todelete")
    page.wait_for_timeout(200)
    page.click("#deleteProviderBtn")
    page.wait_for_timeout(300)

    options = page.evaluate(
        "Array.from(document.getElementById('provider').options).map(o => o.value)"
    )
    assert "todelete" not in options


def test_delete_builtin_blocked(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.select_option("#provider", "elevenlabs")
    page.wait_for_timeout(200)

    display = page.evaluate(
        "getComputedStyle(document.getElementById('deleteProviderBtn')).display"
    )
    assert display == "none"


def test_provider_persistence_reload(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)
    page.fill("#newProviderId", "persist")
    page.fill("#newProviderName", "Persisted")
    page.fill("#newProviderEndpoint", "https://persist.api/v1")
    page.click("#confirmAddProvider")
    page.wait_for_timeout(300)

    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    options = page.evaluate(
        "Array.from(document.getElementById('provider').options).map(o => o.value)"
    )
    assert "persist" in options


def test_cancel_modal(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)
    assert has_class(page, "#addProviderModal", "active")

    page.click("#cancelAddProvider")
    page.wait_for_timeout(200)
    assert not has_class(page, "#addProviderModal", "active")


def test_close_modal_backdrop(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)

    # Click on the modal backdrop (the .modal element itself, not .modal-content)
    page.evaluate("""() => {
        const modal = document.getElementById('addProviderModal');
        modal.dispatchEvent(new MouseEvent('click', {bubbles: true}));
    }""")
    page.wait_for_timeout(200)
    assert not has_class(page, "#addProviderModal", "active")


def test_add_provider_invalid_json(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.click("#addProviderBtn")
    page.wait_for_timeout(200)
    page.fill("#newProviderId", "badjson")
    page.fill("#newProviderName", "Bad JSON")
    page.fill("#newProviderEndpoint", "https://bad.api/v1")
    page.fill("#newProviderParams", "{invalid json}")
    page.click("#confirmAddProvider")
    page.wait_for_timeout(200)
    assert "Invalid JSON" in get_log_text(page) or "JSON" in get_log_text(page)


def test_provider_info_shown(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.select_option("#provider", "elevenlabs")
    page.wait_for_timeout(200)

    display = page.evaluate(
        "document.getElementById('providerInfoRow').style.display"
    )
    info_text = page.evaluate(
        "document.getElementById('providerInfo').textContent"
    )
    assert display != "none"
    assert len(info_text) > 10  # Should have some description text


def test_selected_provider_persisted(page):
    page.click("#settingsToggle")
    page.wait_for_timeout(100)
    page.select_option("#provider", "groq")
    page.wait_for_timeout(200)

    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    val = page.evaluate("document.getElementById('provider').value")
    assert val == "groq"
