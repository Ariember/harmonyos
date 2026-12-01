// Tests for RelayPin.ts: DER SPKI extraction against a real X.509 certificate (reference pin
// computed with python's hashlib over the same extraction), pinned-target parsing, the HTTP/1.1
// head parser, and pin validity.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  certificateMatchesPin, certificatePin, isValidPin, parsePinnedHttpHead, pinnedTarget, subjectPublicKeyInfo,
} from '../main/ets/protocol/RelayPin.ts';
import { utf8Encode } from '../main/ets/crypto/BaseEncoding.ts';

// A self-signed RSA certificate (CN=pin-test) generated with openssl for this test only.
const CERT_DER_B64 =
  'MIIDBzCCAe+gAwIBAgIUHrah304rEO9GFNpiOc05QoFTDMIwDQYJKoZIhvcNAQELBQAwEzERMA8GA1UEAwwIcGluLXRlc3QwHhcNMjYxMjAxMDQ1OTE2WhcNMjYxMjAyMDQ1OTE2WjATMREwDwYDVQQDDAhwaW4tdGVzdDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAIwON2gj5pl18Q4BvpIkIioSqqxNhaO+vC5NtNLIOWWH7H4e2+f4hm9jnEb2S9QVXAh8YD5S7JaH4steyg7253vg0NVujBCb3YWVH3jHezNnvVpLG+caTJqs4Md/KKeRLhR/J2cPOjbAX6r3kvnvA7t1ExrA4h3h5NDpp9YedDKkWVTQaa1JE2ReSgeeJiQaZeuDz1pV/aYAM8k3CxWeLsinjRif7Z2vN/wK8A5cQNubmiP/mOS0fHxmw+1YFLI2j0yxOhoG2l5FgocMFKaBHUCGdWjOm7bJTA7kJcoXXF8N7vE/ZmilCCU8uWGqh6057/i06p+DawAW0Nd/d3qkRzECAwEAAaNTMFEwHQYDVR0OBBYEFI19GUv02XKjPQL+gEi+MwuldP7hMB8GA1UdIwQYMBaAFI19GUv02XKjPQL+gEi+MwuldP7hMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBABCwZmggQT9FOaDIE7/AIQaqCoKZVRZkkkI4jJ8wplBum15eBNX7ZdApgE/U6qmpA8cyIhjiKrCCGY0lbvqeut2ZnYO+S8SeTYAr7UTmGEHeX2wyWk/3OiXxhfdCxfVX37pU4zmlBiAVHt+AhBtU/oAI9NFty84ENjgo2/9oNAm1E7gm0V659m8/jo/T+c8HmsFw+0DNnm3RL7uwkiOtaD3sLuq541GgW9cpaKQWl9RIaWw/3a9fbYVyYBF8hNnqJoSVTwa5cbB/xOvn0FU9F+lvQkRnQlUvJdqZnl6Y5AvmbUWUAuMcetaE6I4uHDcQ7UZp2uy6fz66+yAnbugVXVU=';
const REFERENCE_PIN = 'c6nJu3xRt612Z0qMAMw5Y_fqe7-69iGxSSpCDRENry4';

function certDer() {
  return new Uint8Array(Buffer.from(CERT_DER_B64, 'base64'));
}

test('subjectPublicKeyInfo extracts the SPKI and certificatePin matches the reference', async () => {
  const der = certDer();
  const spki = subjectPublicKeyInfo(der);
  assert.ok(spki !== null);
  assert.equal(spki[0], 0x30);
  assert.equal(await certificatePin(der), REFERENCE_PIN);
  assert.equal(await certificateMatchesPin(der, REFERENCE_PIN), true);
  assert.equal(await certificateMatchesPin(der, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), false);
});

test('subjectPublicKeyInfo refuses truncated or malformed input', () => {
  const der = certDer();
  assert.equal(subjectPublicKeyInfo(der.slice(0, 20)), null);
  assert.equal(subjectPublicKeyInfo(new Uint8Array(0)), null);
  assert.equal(subjectPublicKeyInfo(utf8Encode('not a certificate')), null);
  const broken = der.slice();
  broken[0] = 0x31;
  assert.equal(subjectPublicKeyInfo(broken), null);
});

test('pinnedTarget parses bare-IP origins only', () => {
  assert.deepEqual(pinnedTarget('https://47.77.214.74:34945'), {
    host: '47.77.214.74', port: 34945, hostHeader: '47.77.214.74:34945',
  });
  assert.deepEqual(pinnedTarget('https://203.0.113.7'), {
    host: '203.0.113.7', port: 443, hostHeader: '203.0.113.7',
  });
  assert.deepEqual(pinnedTarget('https://[2001:db8::1]:8443'), {
    host: '2001:db8::1', port: 8443, hostHeader: '[2001:db8::1]:8443',
  });
  assert.equal(pinnedTarget('https://relay.kettu.sh'), null);
  assert.equal(pinnedTarget('http://47.77.214.74:34945'), null);
  assert.equal(pinnedTarget('https://47.77.214.74:0'), null);
  assert.equal(pinnedTarget('https://999.1.1.1'), null);
});

test('parsePinnedHttpHead reads status and consumes lengths', () => {
  const head = utf8Encode('HTTP/1.1 204 No Content\r\nServer: test\r\n\r\n');
  assert.deepEqual(parsePinnedHttpHead(head), { status: 204, bodyLength: 0, bodyStart: head.length });
  const withBody = utf8Encode('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello');
  assert.deepEqual(parsePinnedHttpHead(withBody), { status: 200, bodyLength: 5, bodyStart: withBody.length - 5 });
  const upgrade = utf8Encode('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  assert.deepEqual(parsePinnedHttpHead(upgrade), { status: 101, bodyLength: 0, bodyStart: upgrade.length });
  assert.equal(parsePinnedHttpHead(utf8Encode('HTTP/1.1 200 OK\r\nContent-')), null);
  assert.equal(parsePinnedHttpHead(utf8Encode('garbage\r\n\r\n')), null);
});

test('isValidPin accepts base64url SHA-256 only', () => {
  assert.equal(isValidPin(REFERENCE_PIN), true);
  assert.equal(isValidPin('AAAA'), false);
  assert.equal(isValidPin(''), false);
});
