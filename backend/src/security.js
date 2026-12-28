"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

async function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split("$");
    // Conta migrada do espaço do Muse: hash PBKDF2-SHA256 (210 mil
    // iterações, salt e hash em base64). Aceito só para a mesma senha
    // funcionar nos dois lugares; no primeiro login o backend regrava
    // como scrypt (ver /api/login).
    if (parts[0] === "pbkdf2") {
      const iterations = Number(parts[1]);
      if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 2000000) return false;
      const salt = Buffer.from(parts[2] || "", "base64");
      const expected = Buffer.from(parts[3] || "", "base64");
      if (salt.length < 8 || expected.length < 16) return false;
      const derived = await promisify(crypto.pbkdf2)(password, salt, iterations, expected.length, "sha256");
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
    }
    const [scheme, n, r, p, saltB64, hashB64] = parts;
    if (scheme !== "scrypt") return false;
    const salt = Buffer.from(saltB64, "base64url");
    const expected = Buffer.from(hashB64, "base64url");
    const derived = await scrypt(password, salt, expected.length, {
      N: Number(n), r: Number(r), p: Number(p),
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

// Hash de token/código guardado no banco. Com TOKEN_SECRET dedicado
// (variável secreta do servidor, nunca derivada da URI do banco), usa
// HMAC-SHA256: vazar o banco não basta para forjar sessão/código.
// Sem a variável, cai para SHA-256 simples (compatível com sessões já
// emitidas); ao configurar/trocar TOKEN_SECRET, sessões e códigos
// pendentes são invalidados e todo mundo entra de novo.
function tokenHash(value, secret) {
  const key = String(secret || "");
  if (key.length >= 32) {
    return crypto.createHmac("sha256", key).update(String(value)).digest("hex");
  }
  return sha256(value);
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

// Chave pública do dispositivo do espaço: Ed25519 em SPKI DER base64.
// Devolve a forma canônica (reexportada) e o fingerprint SHA-256 hex do
// DER, ou null se não for uma chave Ed25519 válida. A chave privada nunca
// chega a esta API: ela fica só no servidor do espaço.
function parseSpaceDevicePublicKey(value) {
  try {
    const text = String(value || "").trim();
    if (!text || text.length > 512 || !/^[A-Za-z0-9+/=_-]+$/.test(text)) return null;
    const der = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    const keyObject = crypto.createPublicKey({ key: der, format: "der", type: "spki" });
    if (keyObject.asymmetricKeyType !== "ed25519") return null;
    const canonicalDer = keyObject.export({ type: "spki", format: "der" });
    return {
      publicKey: canonicalDer.toString("base64"),
      fingerprint: sha256Hex(canonicalDer),
      keyObject,
    };
  } catch {
    return null;
  }
}

function verifySpaceDeviceSignature(publicKeyBase64, message, signatureBase64Url) {
  try {
    const parsed = parseSpaceDevicePublicKey(publicKeyBase64);
    if (!parsed) return false;
    const signature = Buffer.from(
      String(signatureBase64Url || "").replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    );
    if (signature.length !== 64) return false;
    return crypto.verify(null, Buffer.from(message, "utf8"), parsed.keyObject, signature);
  } catch {
    return false;
  }
}

function randomToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function safeEqual(a, b) {
  const left = Buffer.from(sha256(a));
  const right = Buffer.from(sha256(b));
  return crypto.timingSafeEqual(left, right);
}

module.exports = {
  hashPassword,
  verifyPassword,
  sha256,
  tokenHash,
  sha256Hex,
  randomToken,
  safeEqual,
  parseSpaceDevicePublicKey,
  verifySpaceDeviceSignature,
};
