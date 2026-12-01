//! Fast, allocation-light PDF *password verification*.
//!
//! The original tool cloned the whole parsed PDF (`Document::clone()`) and ran a full
//! `decrypt()` for **every** candidate password. That is O(document size) per guess and was by
//! far the biggest performance flaw. Real password-recovery tools (pdfcrack, John the Ripper's
//! `pdf2john`) never do that: they read the `/Encrypt` dictionary **once**, then check each
//! candidate with nothing but a few cheap hash/cipher operations against the stored `/U` value.
//!
//! This module implements exactly that for the Standard Security Handler:
//!   * **R2 / R3 / R4** (RC4 40–128-bit, or AESV2) — Algorithm 2 key derivation + the
//!     Algorithm 4/5 user-password check (MD5 + RC4 only — the `/U` check is cipher-independent,
//!     so RC4 *and* AESV2 share it).
//!   * **R5 / R6** (AES-256, PDF 2.0 / Acrobat X) — Algorithm 2.A user check, with the R6
//!     "hardened" hash (Algorithm 2.B: SHA-256/384/512 + AES-128-CBC rounds).
//!
//! Anything we do not recognise is reported as [`Handler::Unsupported`] so the engine can fall
//! back to the slow-but-correct lopdf path. The found password is always re-applied through
//! lopdf once, at the end, to produce the actual decrypted file.

use aes::cipher::{BlockEncrypt, KeyInit};
use aes::Aes128;
use md5::{Digest as Md5Digest, Md5};
use sha2::{Sha256, Sha384, Sha512};

/// The 32-byte padding string from the PDF spec (Algorithm 2, step a).
const PAD: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

/// Which verification algorithm a document needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Handler {
    /// Standard handler revisions 2–4 (RC4 / AESV2): MD5 + RC4 user-password check.
    StandardRc4,
    /// Standard handler revisions 5–6 (AES-256): SHA/AES user-password check.
    Aes256,
    /// Something we don't verify directly (custom handler, odd revision) — use lopdf.
    Unsupported,
}

/// Everything extracted from `/Encrypt` + the trailer that password verification needs. Built
/// once per file; cheap to share across worker threads (it is `Send + Sync`, all owned data).
#[derive(Debug, Clone)]
pub struct EncInfo {
    pub handler: Handler,
    pub revision: i64,
    pub version: i64,
    /// Key length in **bytes** (5 for 40-bit RC4, 16 for 128-bit, 32 for AES-256).
    pub key_len: usize,
    pub o: Vec<u8>,
    pub u: Vec<u8>,
    pub p: i64,
    pub id0: Vec<u8>,
    pub encrypt_metadata: bool,
}

impl EncInfo {
    /// A short, user-facing description of the encryption, e.g. `"AES-256 (R6)"`.
    pub fn describe(&self) -> String {
        match self.handler {
            Handler::StandardRc4 => {
                let bits = self.key_len * 8;
                if self.version >= 4 {
                    format!("RC4/AES {bits}-bit (R{})", self.revision)
                } else {
                    format!("RC4 {bits}-bit (R{})", self.revision)
                }
            }
            Handler::Aes256 => format!("AES-256 (R{})", self.revision),
            Handler::Unsupported => format!("Standard handler R{} (fallback)", self.revision),
        }
    }
}

/// RC4 keystream XORed into `out` (which receives `data XOR keystream`, same length as `data`).
/// **Allocation-free** — the R3/R4 hot path calls this ~21× per candidate, so it must never touch
/// the heap. ~20 lines, no extra dependency. Inputs are short (16–32 bytes).
#[inline]
fn rc4_xor(key: &[u8], data: &[u8], out: &mut [u8]) {
    let mut s: [u8; 256] = [0; 256];
    for (i, b) in s.iter_mut().enumerate() {
        *b = i as u8;
    }
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let (mut i, mut j): (u8, u8) = (0, 0);
    for (idx, &byte) in data.iter().enumerate() {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[(s[i as usize].wrapping_add(s[j as usize])) as usize];
        out[idx] = byte ^ k;
    }
}

/// Allocating convenience wrapper — tests only; the hot path uses `rc4_xor` with stack buffers.
#[cfg(test)]
fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; data.len()];
    rc4_xor(key, data, &mut out);
    out
}

/// Pad/truncate a password to the 32-byte buffer required by Algorithm 2 (step a).
#[inline]
fn pad_password(pw: &[u8]) -> [u8; 32] {
    let mut buf = [0u8; 32];
    let n = pw.len().min(32);
    buf[..n].copy_from_slice(&pw[..n]);
    buf[n..].copy_from_slice(&PAD[..32 - n]);
    buf
}

/// A verifier closed over one file's encryption parameters. `verify(pw)` is the hot path.
pub struct Verifier {
    info: EncInfo,
}

impl Verifier {
    pub fn new(info: EncInfo) -> Self {
        Self { info }
    }

    pub fn info(&self) -> &EncInfo {
        &self.info
    }

    /// `true` iff `password` opens the document. Pure crypto, no allocation of document objects.
    #[inline]
    pub fn verify(&self, password: &[u8]) -> bool {
        match self.info.handler {
            Handler::StandardRc4 => self.verify_rc4(password),
            Handler::Aes256 => self.verify_aes256(password),
            Handler::Unsupported => false,
        }
    }

    // ── Standard handler R2–R4 ──────────────────────────────────────────────────────────────
    /// Algorithm 2 (compute encryption key) + Algorithm 4 (R2) / Algorithm 5 (R3+) user check.
    fn verify_rc4(&self, password: &[u8]) -> bool {
        let info = &self.info;
        // Algorithm 2: derive the file encryption key from the (user) password.
        let mut hasher = Md5::new();
        hasher.update(pad_password(password));
        hasher.update(&info.o);
        hasher.update((info.p as u32).to_le_bytes());
        hasher.update(&info.id0);
        if info.revision >= 4 && !info.encrypt_metadata {
            hasher.update([0xFF, 0xFF, 0xFF, 0xFF]);
        }
        let mut hash = hasher.finalize();
        let n = info.key_len.min(16);
        if info.revision >= 3 {
            for _ in 0..50 {
                let mut h = Md5::new();
                h.update(&hash[..n]);
                hash = h.finalize();
            }
        }
        let key = &hash[..n];

        if info.revision == 2 {
            // Algorithm 4: U = RC4(key, PAD); compare all 32 bytes. Stack buffer, no allocation.
            let mut out = [0u8; 32];
            rc4_xor(key, &PAD, &mut out);
            info.u.len() >= 32 && out[..] == info.u[..32]
        } else {
            // Algorithm 5: U = RC4(key, MD5(PAD || ID)) then 19 RC4 rounds with key^i.
            // Everything runs in fixed stack buffers — no per-candidate heap allocation.
            let mut h = Md5::new();
            h.update(PAD);
            h.update(&info.id0);
            let digest = h.finalize(); // 16 bytes
            let mut buf = [0u8; 16];
            rc4_xor(key, &digest, &mut buf);
            let mut xkey = [0u8; 16];
            for i in 1u8..=19 {
                for (b, k) in xkey[..n].iter_mut().zip(key.iter()) {
                    *b = k ^ i;
                }
                let input = buf; // arrays are Copy → in/out don't alias
                rc4_xor(&xkey[..n], &input, &mut buf);
            }
            // Only the first 16 bytes of /U are the checksum for R3+ (last 16 are arbitrary pad).
            info.u.len() >= 16 && buf[..] == info.u[..16]
        }
    }

    // ── Standard handler R5–R6 (AES-256) ────────────────────────────────────────────────────
    /// Algorithm 2.A user check against `/U` (48 bytes: 32 hash + 8 validation salt + 8 key salt).
    fn verify_aes256(&self, password: &[u8]) -> bool {
        let info = &self.info;
        if info.u.len() < 48 {
            return false;
        }
        let pw: &[u8] = if password.len() > 127 { &password[..127] } else { password };
        let stored = &info.u[..32];
        let validation_salt = &info.u[32..40];
        let computed = if info.revision >= 6 {
            hash_r6(pw, validation_salt, &[])
        } else {
            // R5: single SHA-256 of password || validation salt.
            let mut h = Sha256::new();
            h.update(pw);
            h.update(validation_salt);
            h.finalize().to_vec()
        };
        computed.as_slice() == stored
    }
}

/// Algorithm 2.B — the ISO 32000-2 "hardened" hash used by R6 (AES-256). `udata` is empty for
/// the user password. Returns the 32-byte hash.
fn hash_r6(password: &[u8], salt: &[u8], udata: &[u8]) -> Vec<u8> {
    // Initial K = SHA-256(password || salt || udata).
    let mut k: Vec<u8> = {
        let mut h = Sha256::new();
        h.update(password);
        h.update(salt);
        h.update(udata);
        h.finalize().to_vec()
    };

    // k1 and e are reused across all rounds and pre-sized to the worst case, so neither ever
    // reallocates (clear() keeps capacity). K grows to 64 bytes when a round selects SHA-512, so
    // block_len = password.len() + K.len() + udata.len() ≤ password.len() + 64 + udata.len(); K1 and
    // E are each block_len × 64 bytes. This loop runs 64+ rounds per candidate, so reusing these
    // buffers removes ~3 heap allocations per round (the dominant allocator traffic on the R6 path).
    let max_block = (password.len() + 64 + udata.len()) * 64;
    let mut k1 = Vec::with_capacity(max_block);
    let mut e = Vec::with_capacity(max_block);

    let mut round = 0usize;
    loop {
        // K1 = (password || K || udata) repeated 64 times.
        k1.clear();
        for _ in 0..64 {
            k1.extend_from_slice(password);
            k1.extend_from_slice(&k);
            k1.extend_from_slice(udata);
        }

        // E = AES-128-CBC(key = K[0..16], iv = K[16..32], K1), no padding — written into `e`.
        aes128_cbc_encrypt_into(&k[..16], &k[16..32], &k1, &mut e);

        // Modulo of the sum of the first 16 bytes of E selects the next hash; last byte gates the loop.
        let modulo = e[..16].iter().map(|&b| b as u32).sum::<u32>() % 3;
        let last = *e.last().unwrap();
        // Reuse K's allocation for the next hash (clear keeps capacity; digest reads `e`, writes `k`).
        k.clear();
        match modulo {
            0 => k.extend_from_slice(&Sha256::digest(&e)),
            1 => k.extend_from_slice(&Sha384::digest(&e)),
            _ => k.extend_from_slice(&Sha512::digest(&e)),
        }

        round += 1;
        // Stop once we've done at least 64 rounds and the last byte of E is small enough.
        if round >= 64 && (last as usize) <= round - 32 {
            break;
        }
    }
    k.truncate(32);
    k
}

/// AES-128-CBC encryption with no padding, written into `out` (cleared first) to avoid a fresh
/// allocation on every call — `hash_r6` calls this 64+ times per candidate. Input length is always
/// a multiple of 16 here (K1 = block_len × 64, and 64 is a multiple of 16).
fn aes128_cbc_encrypt_into(key: &[u8], iv: &[u8], data: &[u8], out: &mut Vec<u8>) {
    // `key` is always exactly 16 bytes here (K[0..16]); new_from_slice is the slice constructor.
    let cipher = Aes128::new_from_slice(key).expect("AES-128 key is 16 bytes");
    let mut prev = [0u8; 16];
    prev.copy_from_slice(iv);
    out.clear();
    for chunk in data.chunks(16) {
        let mut block = [0u8; 16];
        for i in 0..16 {
            block[i] = chunk[i] ^ prev[i];
        }
        let mut b = aes::cipher::generic_array::GenericArray::clone_from_slice(&block);
        cipher.encrypt_block(&mut b);
        prev.copy_from_slice(&b);
        out.extend_from_slice(&b);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rc4_known_vector() {
        // RFC 6229 / classic test vector: key "Key", plaintext "Plaintext".
        let out = rc4(b"Key", b"Plaintext");
        assert_eq!(out, vec![0xBB, 0xF3, 0x16, 0xE8, 0xD9, 0x40, 0xAF, 0x0A, 0xD3]);
    }

    #[test]
    fn rc4_is_symmetric() {
        let key = b"secret";
        let data = b"the quick brown fox";
        let enc = rc4(key, data);
        let dec = rc4(key, &enc);
        assert_eq!(&dec, data);
    }

    #[test]
    fn pad_password_short() {
        let p = pad_password(b"12");
        assert_eq!(&p[..2], b"12");
        assert_eq!(p[2], PAD[0]);
        assert_eq!(p.len(), 32);
    }

    #[test]
    fn pad_password_long_truncates() {
        let long = vec![b'a'; 40];
        let p = pad_password(&long);
        assert_eq!(p, [b'a'; 32]);
    }
}
