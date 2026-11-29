// Account discovery pairing verification codes (single-host and multi-host batch).

import { concatBytes, encodeBase64Url, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';

export const DISCOVER_PROLOGUE: Uint8Array = utf8Encode('kettu-channel/1 discover');
const CODE_CONTEXT: Uint8Array = utf8Encode('kettu-pair-code/1');
const GROUP_CODE_CONTEXT: Uint8Array = utf8Encode('kettu-pair-code-group/1');

export interface GroupCodePart {
  relayId: string;
  hash: Uint8Array;
  hostNonce: Uint8Array;
  deviceNonce: Uint8Array;
}

export async function pairCommit(nonce: Uint8Array): Promise<string> {
  const digest = await currentCryptoPrimitives().sha256(nonce);
  return encodeBase64Url(digest);
}

async function sixDigits(parts: ReadonlyArray<Uint8Array>): Promise<string> {
  const digest = await currentCryptoPrimitives().sha256(concatBytes(parts));
  const value = new DataView(digest.buffer, digest.byteOffset, 4).getUint32(0, false);
  return String(value % 1_000_000).padStart(6, '0');
}

export async function pairCode(
  handshakeHash: Uint8Array,
  hostNonce: Uint8Array,
  deviceNonce: Uint8Array
): Promise<string> {
  return sixDigits([CODE_CONTEXT, handshakeHash, hostNonce, deviceNonce]);
}

export async function groupPairCode(parts: ReadonlyArray<GroupCodePart>): Promise<string> {
  const chunks: Uint8Array[] = [GROUP_CODE_CONTEXT];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    chunks.push(utf8Encode(part.relayId));
    chunks.push(part.hash);
    chunks.push(part.hostNonce);
    chunks.push(part.deviceNonce);
  }
  return sixDigits(chunks);
}
