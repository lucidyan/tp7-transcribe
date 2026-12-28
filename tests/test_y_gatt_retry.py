"""Cluster Y: Android fails a Bluetooth operation now and then with a NetworkError; the same call a moment
later works. The handshake must survive that and must still give up on a real failure."""
from tests.helpers import connect_device, wait_for_log

FLAKY = """() => {
    const port = window.__bleMockCharacteristic;
    const fail = () => Promise.reject(new DOMException('GATT operation failed for unknown reason.', 'NetworkError'));
    const write = port.writeValueWithoutResponse.bind(port);
    const subscribe = port.startNotifications.bind(port);
    let writes = 0, subscriptions = 0;
    port.writeValueWithoutResponse = bytes => (writes++ < %d ? fail() : write(bytes));
    port.startNotifications = () => (subscriptions++ < %d ? fail() : subscribe());
}"""


def test_handshake_survives_one_failed_subscription_and_write(page):
    page.evaluate(FLAKY % (1, 1))
    connect_device(page)
    wait_for_log(page, "Bluetooth subscription got no answer, connecting again (1/7)")
    wait_for_log(page, "Bluetooth GREETING failed (GATT operation failed for unknown reason.), retrying")
    assert page.is_visible("#disconnect-btn")


def test_a_write_that_keeps_failing_ends_the_attempt_with_the_reason(page):
    page.evaluate(FLAKY % (99, 0))
    page.click("#connect-btn")
    wait_for_log(page, "GATT operation failed for unknown reason", timeout=15000)
    page.wait_for_selector("#connect-btn:visible", timeout=15000)
    assert not page.is_visible("#disconnect-btn")


def test_a_characteristic_that_refuses_writes_without_response_gets_writes_with_response(page):
    """Android refuses a write without response unless the characteristic declares it; Apple does not care."""
    page.evaluate("""() => {
        const port = window.__bleMockCharacteristic;
        const deliver = port.writeValueWithoutResponse.bind(port);
        window.__withResponse = 0;
        port.writeValueWithoutResponse = () => Promise.reject(
            new DOMException('GATT operation failed for unknown reason.', 'NetworkError'));
        port.writeValueWithResponse = bytes => { window.__withResponse++; return deliver(bytes); };
    }""")
    connect_device(page)
    wait_for_log(page, "switching to writes with response")
    assert page.is_visible("#disconnect-btn")
    assert page.evaluate("window.__withResponse") >= 2      # greeting and session start both got through


def test_declared_properties_pick_the_write_kind_up_front(page):
    page.evaluate("""() => {
        const port = window.__bleMockCharacteristic;
        const deliver = port.writeValueWithoutResponse.bind(port);
        window.__without = 0;
        port.properties = { write: true, writeWithoutResponse: false, notify: true };
        port.writeValueWithoutResponse = () => { window.__without++; return Promise.reject(new Error('must not be used')); };
        port.writeValueWithResponse = bytes => deliver(bytes);
    }""")
    connect_device(page)
    assert page.evaluate("window.__without") == 0
    wait_for_log(page, "Bluetooth characteristic: write true, write without response false, notify true")


def test_a_subscription_that_never_answers_is_cut_short_and_the_connection_made_again(page):
    """Android 17: the browser sometimes never reports the subscription, and the TP-7 hangs up 18 s later."""
    page.evaluate("""() => {
        const port = window.__bleMockCharacteristic;
        const subscribe = port.startNotifications.bind(port);
        let calls = 0;
        port.startNotifications = () => (calls++ ? subscribe() : new Promise(() => {}));
    }""")
    page.click("#connect-btn")
    wait_for_log(page, "Bluetooth subscription got no answer, connecting again (1/7)", timeout=10000)
    page.wait_for_function(
        "() => document.getElementById('status-text')?.textContent.includes('Connected')", timeout=15000)
    assert page.is_visible("#disconnect-btn")
