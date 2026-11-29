// HarmonyOS @kit.CryptoArchitectureKit adapter implementing CryptoPrimitives.
// Call registerHarmonyCrypto() once during EntryAbility startup on HarmonyOS devices.

import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { setCryptoPrimitives } from './Primitives';
import type {
  AesGcmCipher,
  CryptoPrimitives,
  Ed25519KeyPair,
  X25519KeyPair,
} from './Primitives';

const GCM_TAG_LEN = 16;

class HarmonyAesGcm implements AesGcmCipher {
  private readonly symKey: cryptoFramework.SymKey;

  constructor(symKey: cryptoFramework.SymKey) {
    this.symKey = symKey;
  }

  async seal(nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
    const params: cryptoFramework.GcmParamsSpec = {
      iv: { data: nonce },
      aad: { data: aad },
      authTag: { data: new Uint8Array(GCM_TAG_LEN) },
      algName: 'GcmParamsSpec',
    };
    await cipher.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, this.symKey, params);
    const part = plaintext.length > 0 ? await cipher.update({ data: plaintext }) : null;
    const finalTag = await cipher.doFinal(null);
    const body = part?.data ?? new Uint8Array(0);
    const tag = finalTag?.data ?? new Uint8Array(0);
    const combined = new Uint8Array(body.length + tag.length);
    combined.set(body, 0);
    combined.set(tag, body.length);
    return combined;
  }

  async open(nonce: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    if (ciphertext.length < GCM_TAG_LEN) {
      throw new Error('AES-GCM ciphertext is too short');
    }
    const body = ciphertext.subarray(0, ciphertext.length - GCM_TAG_LEN);
    const tag = ciphertext.subarray(ciphertext.length - GCM_TAG_LEN);
    const cipher = cryptoFramework.createCipher('AES256|GCM|NoPadding');
    const params: cryptoFramework.GcmParamsSpec = {
      iv: { data: nonce },
      aad: { data: aad },
      authTag: { data: tag },
      algName: 'GcmParamsSpec',
    };
    await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE, this.symKey, params);
    const part = body.length > 0 ? await cipher.update({ data: body }) : null;
    const tail = await cipher.doFinal(null);
    const a = part?.data ?? new Uint8Array(0);
    const b = tail?.data ?? new Uint8Array(0);
    const plain = new Uint8Array(a.length + b.length);
    plain.set(a, 0);
    plain.set(b, a.length);
    return plain;
  }
}

export class HarmonyCryptoPrimitives implements CryptoPrimitives {
  readonly name: string = 'harmony-crypto-kit';

  randomBytes(length: number): Uint8Array {
    const rand = cryptoFramework.createRandom();
    return rand.generateRandomSync(length).data;
  }

  async sha256(data: Uint8Array): Promise<Uint8Array> {
    const md = cryptoFramework.createMd('SHA256');
    if (data.length > 0) {
      await md.update({ data });
    }
    return (await md.digest()).data;
  }

  async hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const mac = cryptoFramework.createMac('SHA256');
    const symKeyGen = cryptoFramework.createSymKeyGenerator('HMAC');
    const symKey = await symKeyGen.convertKey({ data: key });
    await mac.init(symKey);
    if (data.length > 0) {
      await mac.update({ data });
    }
    return (await mac.doFinal()).data;
  }

  async aesGcm(key: Uint8Array): Promise<AesGcmCipher> {
    const symKeyGen = cryptoFramework.createSymKeyGenerator('AES256');
    const symKey = await symKeyGen.convertKey({ data: key });
    return new HarmonyAesGcm(symKey);
  }

  async generateX25519KeyPair(): Promise<X25519KeyPair> {
    const generator = cryptoFramework.createAsyKeyGenerator('X25519');
    const pair = await generator.generateKeyPair();
    const privBlob = pair.priKey.getEncoded();
    const pubBlob = pair.pubKey.getEncoded();
    return {
      privateKey: privBlob.data.slice(privBlob.data.length - 32),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  async importX25519KeyPair(privateKey: Uint8Array): Promise<X25519KeyPair> {
    const generator = cryptoFramework.createAsyKeyGenerator('X25519');
    const pair = await generator.convertKey(null, { data: privateKey });
    const pubBlob = pair.pubKey.getEncoded();
    return {
      privateKey: privateKey.slice(),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  async x25519(privateKey: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array> {
    const generator = cryptoFramework.createAsyKeyGenerator('X25519');
    const localPair = await generator.convertKey(null, { data: privateKey });
    const remotePair = await generator.convertKey({ data: publicKey }, null);
    const agreement = cryptoFramework.createKeyAgreement('X25519');
    const secret = await agreement.generateSecret(localPair.priKey, remotePair.pubKey);
    return secret.data;
  }

  async generateEd25519KeyPair(): Promise<Ed25519KeyPair> {
    const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
    const pair = await generator.generateKeyPair();
    const privBlob = pair.priKey.getEncoded();
    const pubBlob = pair.pubKey.getEncoded();
    return {
      seed: privBlob.data.slice(privBlob.data.length - 32),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  async importEd25519KeyPair(seed: Uint8Array): Promise<Ed25519KeyPair> {
    const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
    const pair = await generator.convertKey(null, { data: seed });
    const pubBlob = pair.pubKey.getEncoded();
    return {
      seed: seed.slice(),
      publicKey: pubBlob.data.slice(pubBlob.data.length - 32),
    };
  }

  async ed25519Sign(seed: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
    const pair = await generator.convertKey(null, { data: seed });
    const signer = cryptoFramework.createSign('Ed25519');
    await signer.init(pair.priKey);
    return (await signer.sign({ data })).data;
  }

  async ed25519Verify(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
    try {
      const generator = cryptoFramework.createAsyKeyGenerator('Ed25519');
      const pair = await generator.convertKey({ data: publicKey }, null);
      const verifier = cryptoFramework.createVerify('Ed25519');
      await verifier.init(pair.pubKey);
      return await verifier.verify({ data }, { data: signature });
    } catch {
      return false;
    }
  }
}

export function registerHarmonyCrypto(): void {
  setCryptoPrimitives(new HarmonyCryptoPrimitives());
}
