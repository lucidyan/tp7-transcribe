"""Cluster A: App Initialization & UI Basics (10 tests)."""

import pytest
from tests.helpers import (
    wait_for_log, get_log_text, is_visible, is_disabled, has_class,
    element_exists, get_element_text,
)


def test_page_loads_without_console_errors(page):
    """No JS errors in console."""
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.reload(wait_until="networkidle")
    page.wait_for_function(
        "() => document.getElementById('log')?.textContent.includes('Ready')",
        timeout=10000,
    )
    assert len(errors) == 0, f"Console errors: {errors}"


def test_all_sections_present(page):
    """Core elements exist in the DOM."""
    for sel in [
        "#status", "#track-section", "#result-section",
        "#transfer-btn", "#settingsBlock", "#log",
    ]:
        assert element_exists(page, sel), f"Missing element: {sel}"


def test_initial_state_disconnected(page):
    """Status shows Disconnected, connect btn visible, transfer/transcribe disabled."""
    assert get_element_text(page, "#status-text") == "Disconnected"
    assert is_visible(page, "#connect-btn")
    assert is_disabled(page, "#transfer-btn")
    assert is_disabled(page, "#transcribe-btn")


def test_track_section_hidden_initially(page):
    """Track section hidden at start."""
    assert has_class(page, "#track-section", "hidden")


def test_result_section_hidden_initially(page):
    """Result section hidden at start."""
    assert has_class(page, "#result-section", "hidden")


def test_browser_section_hidden_no_data(page):
    """Browser section hidden when no stored transcriptions."""
    assert has_class(page, "#browser-section", "hidden")


def test_settings_collapsed_initially(page):
    """Settings block starts collapsed."""
    assert has_class(page, "#settingsBlock", "collapsed")


def test_log_shows_ready(page):
    """Log contains the Ready message."""
    log_text = get_log_text(page)
    assert "Ready. Connect to TP-7 to begin." in log_text


def test_transport_defaults_to_bluetooth(page):
    assert page.evaluate("document.getElementById('transport-select').value") == "ble"


def test_transport_warning_hidden_when_both_available(page):
    assert has_class(page, "#transport-warning", "hidden")


def test_transport_warning_shown_without_bluetooth(page_no_ble):
    assert not has_class(page_no_ble, "#transport-warning", "hidden")
    assert "Bluetooth unavailable" in get_element_text(page_no_ble, "#transport-warning")
    assert page_no_ble.evaluate("document.getElementById('transport-select').value") == "usb"


def test_usb_option_disabled_without_web_midi(page_no_midi):
    assert not has_class(page_no_midi, "#transport-warning", "hidden")
    assert "USB MIDI unavailable" in get_element_text(page_no_midi, "#transport-warning")
    assert page_no_midi.evaluate("document.querySelector('#transport-select option[value=\"usb\"]').disabled")
