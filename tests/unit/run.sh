#!/bin/bash
# Run Node.js unit tests for the pure library layer (no browser needed)
set -e
cd "$(dirname "$0")/../.."
node --test tests/unit/test_midi.js tests/unit/test_adpcm.js tests/unit/test_protocol.js tests/unit/test_crypto.js tests/unit/test_stock.js tests/unit/test_diarize.js tests/unit/test_adapters.js
