import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeXml, formatEdgeRate, EdgeTtsEngine } from '../tts/edgeEngine';
import { mapRateToSapi, NativeTtsEngine } from '../tts/nativeEngine';

test('mapRateToSapi clamps and maps multipliers to SAPI range', () => {
  assert.equal(mapRateToSapi(1.0), 0);
  assert.equal(mapRateToSapi(0.5), -5);
  assert.equal(mapRateToSapi(2.5), 8);
  assert.equal(mapRateToSapi(0.1), -5);
});

test('escapeXml and formatEdgeRate produce valid SSML values', () => {
  assert.equal(escapeXml('a < b & "c"'), 'a &lt; b &amp; &quot;c&quot;');
  assert.equal(formatEdgeRate(1.0), '+0%');
  assert.equal(formatEdgeRate(1.25), '+25%');
  assert.equal(formatEdgeRate(0.75), '-25%');
});

test('NativeTtsEngine lists installed OS voices via worker', async () => {
  const engine = new NativeTtsEngine();
  try {
    const voices = await engine.listVoices();
    assert.ok(Array.isArray(voices));
    if (process.platform === 'win32') {
      assert.ok(voices.length > 0, 'Expected at least one installed Windows SAPI voice');
    }
  } finally {
    engine.dispose();
  }
});

test('EdgeTtsEngine returns voices and disposes cleanly', async () => {
  const engine = new EdgeTtsEngine();
  try {
    const voices = await engine.listVoices();
    assert.ok(voices.length > 0);
    assert.ok(voices.some((v) => v.lang.startsWith('es-')));
    assert.ok(voices.some((v) => v.lang.startsWith('en-')));
  } finally {
    engine.dispose();
  }
});
